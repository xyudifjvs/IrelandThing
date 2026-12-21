import { prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { audit } from "../access";
import { exactAddressKey, formatHtoAddress } from "./address";
import { manualClosingEdit, manualClosingInput, htoPrice } from "./contracts";
import {
  decimalCents,
  lockHtoOperations,
  requireHtoTeamMember,
} from "./storage";

const weatherlyManual = manualClosingInput.extend({
  status: z.enum(["under_contract", "closed", "fell_through"]),
  finalSalePriceCents: htoPrice.nullable().optional(),
});
const weatherlyManualEdit = weatherlyManual.extend({
  expectedRevision: manualClosingEdit.shape.expectedRevision,
});

async function validateAgent(
  tx: Parameters<typeof requireHtoTeamMember>[0],
  id: string | null,
  weatherly: boolean,
) {
  if (!weatherly) return requireHtoTeamMember(tx, id);
  if (
    id &&
    !(await tx.rosterAgent.findFirst({
      where: { id, business: "weatherly", archivedAt: null },
      select: { id: true },
    }))
  )
    throw new HttpError(
      422,
      "WEATHERLY_AGENT_REQUIRED",
      "Select an active Weatherly agent.",
    );
}

function manualData(
  input: z.infer<typeof manualClosingInput> & {
    finalSalePriceCents?: number | null;
  },
) {
  const propertyAddress = formatHtoAddress(input.address);
  const listing = input.status === "active_listing";
  // Older open tabs used closeDate for expected dates. Only the new, split
  // payload (or an explicit Closed status) treats it as an actual closing.
  const actualDate =
    input.status === "closed" || input.contractClosingDate !== undefined
      ? input.closeDate
      : null;
  const contractDate =
    input.contractClosingDate === undefined && input.status !== "closed"
      ? input.closeDate
      : input.contractClosingDate;
  return {
    manualAgentRosterId: input.agentRosterId,
    manualPropertyAddress: propertyAddress,
    manualAddress: input.address,
    manualClients: input.clients,
    manualSide: input.side,
    manualStatus: actualDate ? "closed" : input.status,
    manualCloseDate: actualDate,
    ...(contractDate !== undefined
      ? { manualContractClosingDate: contractDate }
      : {}),
    manualListedDate: input.listedDate,
    ...(input.listPriceCents !== undefined
      ? { listPriceCents: input.listPriceCents }
      : {}),
    manualPriceCents: listing ? null : input.purchasePriceCents,
    manualFinalSalePriceCents: input.finalSalePriceCents,
    matchKey: exactAddressKey(propertyAddress),
  };
}

export async function addManualClosing(
  actor: Principal,
  raw: unknown,
  weatherly = false,
) {
  assertCoordinator(actor);
  const input = (weatherly ? weatherlyManual : manualClosingInput).parse(raw);
  return prisma.$transaction(async (tx) => {
    await lockHtoOperations(tx);
    await validateAgent(tx, input.agentRosterId, weatherly);
    const row = await tx.htoClosing.create({
      data: manualData(input),
      select: { id: true, revision: true },
    });
    await audit(tx, actor, "hto.manual_added", "HtoClosing", row.id, null);
    return row;
  });
}

export async function updateManualClosing(
  actor: Principal,
  id: string,
  raw: unknown,
  weatherly = false,
) {
  assertCoordinator(actor);
  const input = (weatherly ? weatherlyManualEdit : manualClosingEdit).parse(
    raw,
  );
  return prisma.$transaction(async (tx) => {
    await lockHtoOperations(tx);
    const current = await tx.htoClosing.findUnique({ where: { id } });
    if (!current)
      throw new HttpError(404, "HTO_ROW_NOT_FOUND", "Closing row not found.");
    if (current.matterId || current.revision !== input.expectedRevision)
      throw new HttpError(
        409,
        "REVISION_CONFLICT",
        "This closing row changed. Refresh and edit it again.",
      );
    if (current.manualAgentRosterId !== input.agentRosterId)
      await validateAgent(tx, input.agentRosterId, weatherly);
    const data = manualData(input);
    const row = await tx.htoClosing.update({
      where: { id },
      data: { ...data, revision: { increment: 1 } },
      select: { id: true, revision: true },
    });
    const previous = decimalCents(current.manualPriceCents);
    if (previous !== data.manualPriceCents) {
      await audit(tx, actor, "hto.price_changed", "HtoClosing", id, null, {
        previousPurchasePriceCents: previous,
        purchasePriceCents: data.manualPriceCents,
      });
    }
    await audit(tx, actor, "hto.manual_updated", "HtoClosing", id, null, {
      previousStatus: current.manualStatus,
      status: data.manualStatus,
    });
    return row;
  });
}

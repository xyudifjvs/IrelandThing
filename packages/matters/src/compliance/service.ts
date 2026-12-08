import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma, Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { audit, requireMatter } from "../access";
import { fileReviewPending } from "../file-review";
import {
  complianceLists,
  complianceEmailStepKey,
  type ComplianceEmailContext,
  complianceFolders,
  compliancePreferences,
  emptyComplianceRow,
  signerChoices,
  type ComplianceSnapshot,
  type ComplianceState,
  type ComplianceSideState,
} from "./model";

const folderId = z.enum(["01", "02", "03", "04", "05", "06", "07", "08"]);
const side = z.enum(["buyer", "seller"]);
const status = z.enum([
  "not_started",
  "done",
  "waiting",
  "not_needed",
  "waiting_agent",
  "submitted",
]);
const rowPatch = z
  .object({
    status: status.optional(),
    note: z.string().max(5000).optional(),
    signers: z.array(z.enum(signerChoices)).max(5).optional(),
    otherSigner: z.string().max(200).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Provide a row change.");
const preferences = z
  .object({
    openFolders: z.array(folderId).max(8).optional(),
    hideCompleted: z.boolean().optional(),
    hideNotNeeded: z.boolean().optional(),
  })
  .strict();
const itemName = z
  .string()
  .max(300)
  .refine((value) => !!value.trim(), "Enter an item name.");
const operation = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("row"),
      rowId: z.string().min(1).max(200),
      patch: rowPatch,
    })
    .strict(),
  z.object({ type: z.literal("add"), folderId, name: itemName }).strict(),
  z
    .object({ type: z.literal("remove"), rowId: z.string().min(1).max(200) })
    .strict(),
  z
    .object({
      type: z.literal("preferences"),
      patch: preferences.refine(
        (value) => Object.keys(value).length > 0,
        "Provide a preference change.",
      ),
    })
    .strict(),
]);
const inputSchema = z
  .object({ expectedRevision: z.number().int().nonnegative(), side, operation })
  .strict();
const savedRow = z
  .object({
    status,
    completedOn: z.string().nullable(),
    signers: z.array(z.string()),
    otherSigner: z.string(),
    note: z.string(),
  })
  .strict();
const sideState = z
  .object({
    rows: z.record(z.string(), savedRow),
    customItems: z.array(
      z.object({ id: z.string(), folderId, name: z.string() }).strict(),
    ),
    preferences: preferences.optional(),
  })
  .strict();
const stateSchema = z
  .object({ buyer: sideState.optional(), seller: sideState.optional() })
  .strict();
function editable(matter: { stage: string; details: Prisma.JsonValue }) {
  return (
    !fileReviewPending(matter) &&
    ["listing", "under_contract", "closing", "closed", "terminated"].includes(
      matter.stage,
    )
  );
}
function snapshot(
  matter: {
    id: string;
    side: string;
    stage: string;
    details: Prisma.JsonValue;
  },
  saved: { state: Prisma.JsonValue; revision: number } | null,
): ComplianceSnapshot {
  const currentSide = side.parse(matter.side);
  const state = stateSchema.parse(saved?.state ?? {});
  const folders = complianceFolders(currentSide, state[currentSide]);
  return {
    matterId: matter.id,
    side: currentSide,
    revision: saved?.revision ?? 0,
    editable: editable(matter),
    folders,
    preferences: compliancePreferences(
      folders,
      state[currentSide]?.preferences,
    ),
  };
}
export async function getCompliance(actor: Principal, matterId: string) {
  assertCoordinator(actor);
  return prisma.$transaction(
    async (tx) => {
      const matter = await requireMatter(actor, matterId, false, tx);
      const saved = await tx.matterCompliance.findUnique({
        where: { matterId },
      });
      return snapshot(matter, saved);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
function today(now: Date, zone: string | null) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone || "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  }
}
export async function updateCompliance(
  actor: Principal,
  matterId: string,
  raw: unknown,
  now = new Date(),
) {
  assertCoordinator(actor);
  const input = inputSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    // Lock the parent for lifecycle/side races without changing its revision or firing workflow hooks.
    const matter = await requireMatter(actor, matterId, true, tx);
    if (
      !editable(matter) &&
      (input.operation.type !== "preferences" || fileReviewPending(matter))
    )
      throw new HttpError(
        409,
        "COMPLIANCE_READ_ONLY",
        "Compliance is read-only on pending or archived files.",
      );
    if (matter.side !== input.side)
      throw new HttpError(
        409,
        "COMPLIANCE_SIDE_CHANGED",
        "The transaction side changed. Reload Compliance before editing.",
      );
    const saved = await tx.matterCompliance.findUnique({ where: { matterId } });
    if ((saved?.revision ?? 0) !== input.expectedRevision)
      throw new HttpError(
        409,
        "REVISION_CONFLICT",
        "Compliance changed. Reload before editing so saved changes are preserved.",
      );
    const previous = snapshot(matter, saved);
    const state: ComplianceState = stateSchema.parse(saved?.state ?? {});
    const current: ComplianceSideState = state[input.side] ?? {
      rows: {},
      customItems: [],
    };
    current.preferences = { ...previous.preferences, ...current.preferences };
    state[input.side] = current;
    const op = input.operation;
    if (op.type === "preferences")
      current.preferences = {
        ...current.preferences,
        ...op.patch,
        ...(op.patch.openFolders
          ? { openFolders: [...new Set(op.patch.openFolders)] }
          : {}),
      };
    else if (op.type === "add") {
      if (
        current.customItems.filter((item) => item.folderId === op.folderId)
          .length >= 100
      )
        throw new HttpError(
          422,
          "COMPLIANCE_ITEM_LIMIT",
          "This folder has reached its limit of 100 added items.",
        );
      const id = `custom:${randomUUID()}`;
      current.customItems.push({ id, folderId: op.folderId, name: op.name });
      current.rows[id] = emptyComplianceRow();
      current.preferences.openFolders = [
        ...new Set([...(current.preferences.openFolders ?? []), op.folderId]),
      ];
    } else {
      const row = previous.folders
        .flatMap((folder) => folder.items)
        .find((item) => item.id === op.rowId);
      if (!row)
        throw new HttpError(
          404,
          "COMPLIANCE_ITEM_NOT_FOUND",
          "This Compliance row is unavailable.",
        );
      if (op.type === "remove") {
        if (!row.custom)
          throw new HttpError(
            422,
            "STANDARD_COMPLIANCE_ROW",
            "Standard rows cannot be removed. Mark them Not needed instead.",
          );
        current.customItems = current.customItems.filter(
          (item) => item.id !== op.rowId,
        );
        delete current.rows[op.rowId];
        await tx.privateTodo.updateMany({
          where: {
            matterId,
            linkKind: "compliance",
            linkId: op.rowId,
            linkSide: input.side,
          },
          data: {
            linkKind: null,
            linkId: null,
            linkSide: null,
            revision: { increment: 1 },
          },
        });
      } else {
        const allowed = row.review
          ? ["not_started", "waiting_agent", "submitted", "not_needed"]
          : row.emailReviewId
            ? ["not_started", "done", "not_needed"]
            : ["not_started", "done", "waiting", "not_needed"];
        if (op.patch.status && !allowed.includes(op.patch.status))
          throw new HttpError(
            422,
            "INVALID_COMPLIANCE_STATUS",
            "Choose a status available for this row.",
          );
        const old = current.rows[op.rowId] ?? emptyComplianceRow();
        current.rows[op.rowId] = {
          ...old,
          ...op.patch,
          ...(op.patch.signers
            ? { signers: [...new Set(op.patch.signers)] }
            : {}),
          completedOn:
            op.patch.status === undefined
              ? old.completedOn
              : ["done", "submitted"].includes(op.patch.status)
                ? ((["done", "submitted"].includes(old.status)
                    ? old.completedOn
                    : null) ?? today(now, matter.deadlineTimeZone))
                : null,
        };
        if (
          row.emailReviewId &&
          op.patch.status === "done" &&
          old.status !== "done"
        ) {
          current.rows[row.emailReviewId] = {
            ...(current.rows[row.emailReviewId] || emptyComplianceRow()),
            status: "waiting_agent",
            completedOn: null,
          };
        }
      }
    }
    const result = await tx.matterCompliance.upsert({
      where: { matterId },
      create: { matterId, state: state as unknown as Prisma.InputJsonValue },
      update: {
        state: state as unknown as Prisma.InputJsonValue,
        revision: { increment: 1 },
      },
    });
    // Audit the action, without copying private note or signer text into activity.
    await audit(
      tx,
      actor,
      "compliance.updated",
      "MatterCompliance",
      matterId,
      matterId,
      { operation: op.type, side: input.side, revision: result.revision },
    );
    return snapshot(matter, result);
  });
}

export function validateComplianceEmailContext(
  matter: { side: string },
  templateKey: string | null | undefined,
  context: ComplianceEmailContext,
) {
  if (
    matter.side !== context.side ||
    templateKey !== complianceEmailStepKey ||
    !complianceLists[context.side].some((f) =>
      f.items.some((i) => i.id === context.rowId && i.emailReviewId),
    )
  )
    throw new HttpError(
      422,
      "INVALID_COMPLIANCE_EMAIL",
      "Choose the linked compliance template and current file row.",
    );
  return context;
}
/** Called only inside the transaction that records a confirmed provider receipt. */
export async function finishComplianceEmail(
  tx: Prisma.TransactionClient,
  draftId: string,
  sentAt: Date,
) {
  const initial = await tx.emailDraft.findUniqueOrThrow({
    where: { id: draftId },
  });
  await tx.$queryRaw`SELECT "id" FROM "Matter" WHERE "id" = ${initial.matterId} FOR UPDATE`;
  const draft = await tx.emailDraft.findUniqueOrThrow({
    where: { id: draftId },
  });
  const details =
    draft.details &&
    typeof draft.details === "object" &&
    !Array.isArray(draft.details)
      ? draft.details
      : {};
  const parsed = z
    .object({ side, rowId: z.string() })
    .safeParse(details.complianceContext);
  if (
    draft.status !== "sent" ||
    !draft.sentAt ||
    !parsed.success ||
    details.complianceAppliedAt
  )
    return;
  await tx.$queryRaw`SELECT "id" FROM "Matter" WHERE "id" = ${draft.matterId} FOR UPDATE`;
  const matter = await tx.matter.findUnique({ where: { id: draft.matterId } });
  if (
    !matter ||
    matter.stage === "archived" ||
    matter.side !== parsed.data.side
  )
    return;
  const row = complianceLists[parsed.data.side]
    .flatMap((f) => f.items)
    .find((r) => r.id === parsed.data.rowId);
  if (!row?.emailReviewId) return;
  const saved = await tx.matterCompliance.findUnique({
    where: { matterId: draft.matterId },
  });
  const state: ComplianceState = stateSchema.parse(saved?.state || {}),
    current = state[parsed.data.side] || { rows: {}, customItems: [] };
  state[parsed.data.side] = current;
  current.rows[row.id] = {
    ...(current.rows[row.id] || emptyComplianceRow()),
    status: "done",
    completedOn: today(sentAt, matter.deadlineTimeZone),
  };
  current.rows[row.emailReviewId] = {
    ...(current.rows[row.emailReviewId] || emptyComplianceRow()),
    status: "waiting_agent",
    completedOn: null,
  };
  await tx.matterCompliance.upsert({
    where: { matterId: matter.id },
    create: {
      matterId: matter.id,
      state: state as unknown as Prisma.InputJsonValue,
    },
    update: {
      state: state as unknown as Prisma.InputJsonValue,
      revision: { increment: 1 },
    },
  });
  await tx.emailDraft.update({
    where: { id: draftId },
    data: {
      details: { ...details, complianceAppliedAt: sentAt.toISOString() },
    },
  });
}

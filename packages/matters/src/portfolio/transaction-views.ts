import { prisma, type Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { matterScope } from "../access";
import { fileReviewPending } from "../file-review";
import { exactAddressKey, formatHtoAddress } from "../hto-operations/address";
import { htoAddress, htoClientName } from "../hto-operations/contracts";
import { htoInclude, decimalCents } from "../hto-operations/storage";
import { archivedOutcome, closingRecord } from "./closing-record";
import { addCivilDays, civilDay, milestoneInclude, object } from "./milestones";

const postalStates = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI".split(
    " ",
  ),
);

const period = z.enum([
  "this_month",
  "last_month",
  "this_year",
  "last_year",
  "all_time",
]);

const filters = z
  .object({
    status: z
      .enum(["all", "under_contract", "closed", "terminated"])
      .default("all"),
    side: z.enum(["all", "buyer", "seller"]).default("all"),
    range: period.default("all_time"),
    productionRange: period.default("this_year"),
    export: z.literal("1").optional(),
    agent: z.string().max(200).optional(),
    q: z.string().trim().max(200).default(""),
    page: z.coerce.number().int().min(1).default(1),
  })
  .strict();

const include = {
  ...milestoneInclude,
  rosterAgent: { select: { id: true, name: true } },
  agent: { select: { name: true } },
  contacts: {
    where: { retiredAt: null, role: { in: ["client", "buyer", "seller"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, name: true, email: true, phone: true },
  },
} satisfies Prisma.MatterInclude;
type File = Prisma.MatterGetPayload<{ include: typeof include }>;

export function transactionClients(file: {
  contacts: { name: string }[];
  details: Prisma.JsonValue;
}) {
  if (file.contacts.length)
    return file.contacts.map(({ name }) => name).filter(Boolean);
  const saved = object(file.details).clients;
  return Array.isArray(saved)
    ? saved
        .map((person) => object(person).name)
        .filter((name): name is string => typeof name === "string")
    : [];
}

function editorAddress(file: Pick<File, "propertyAddress" | "details">) {
  const full = file.propertyAddress.trim();
  if (!full) return null;
  const stored = htoAddress.safeParse(object(file.details).structuredAddress);
  if (
    stored.success &&
    exactAddressKey(formatHtoAddress(stored.data)) === exactAddressKey(full)
  )
    return stored.data;

  // Read the postal suffix from the right, keeping any unit in the street.
  const parts = full.split(",").map((part) => part.trim());
  const tail = parts[parts.length - 1] ?? "";
  const postal = /^(.*?)(?:\s+|^)([A-Za-z]{2})(?:\s+(\d{5}(?:-\d{4})?))?$/.exec(
    tail,
  );
  const zipOnly = /^(.*?)(?:\s+|^)(\d{5}(?:-\d{4})?)$/.exec(tail);
  const hasState =
    postal &&
    postalStates.has(postal[2]?.toUpperCase() ?? "") &&
    (postal[3] || parts.length >= 3 || tail.length === 2);
  const state = hasState ? (postal[2]?.toUpperCase() ?? "") : "";
  const zip = hasState
    ? (postal[3] ?? "")
    : parts.length > 1
      ? (zipOnly?.[2] ?? "")
      : "";
  if (state || zip) {
    const remainder = (hasState ? postal[1] : zipOnly?.[1])?.trim();
    if (remainder) parts[parts.length - 1] = remainder;
    else parts.pop();
  }
  const city = parts.length > 1 ? (parts.pop() ?? "") : "";
  return { street: parts.join(", ") || full, city, state, zip };
}

function fromMatter(file: File, operations: boolean) {
  const status = archivedOutcome(file);
  const { actualCloseDate, contractCloseDate, scheduled } = closingRecord(file);
  return {
    id: file.id,
    matterId: file.id,
    revision: file.revision,
    property: file.propertyAddress,
    agentId: file.rosterAgent?.id ?? null,
    agent: file.rosterAgent?.name ?? file.agent?.name ?? null,
    clients: transactionClients(file),
    side: file.side,
    status: status === "closing" ? "under_contract" : status,
    archived: file.stage === "archived",
    actualCloseDate,
    contractCloseDate,
    scheduled,
    contractPrice: decimalCents(file.purchasePriceCents),
    finalPrice:
      status === "closed"
        ? decimalCents(file.finalSalePriceCents ?? file.purchasePriceCents)
        : null,
    manual: null,
    ...(operations
      ? {
          editorAddress: editorAddress(file),
          editorClients: file.contacts.map(({ id, name, email, phone }) => ({
            id,
            name,
            firstName: "",
            lastName: "",
            email,
            phone,
          })),
        }
      : {}),
  };
}

function fromManual(
  row: Prisma.HtoClosingGetPayload<{ include: typeof htoInclude }>,
):
  | (Omit<ReturnType<typeof fromMatter>, "matterId" | "manual"> & {
      matterId: null;
      manual: {
        address: z.infer<typeof htoAddress>;
        clients: {
          firstName: string;
          lastName: string;
          email: string;
          phone: string;
        }[];
      };
    })
  | null {
  const address = htoAddress.safeParse(row.manualAddress);
  if (
    !address.success ||
    !row.manualPropertyAddress ||
    !row.manualSide ||
    row.manualStatus === "active_listing"
  )
    return null;
  const status =
    row.manualStatus === "fell_through" ? "terminated" : row.manualStatus;
  if (!status) return null;
  const clients = (
    Array.isArray(row.manualClients) ? row.manualClients : []
  ).map((value) => {
    const entry = object(value);
    const field = (name: string) =>
      typeof entry[name] === "string" ? String(entry[name]) : "";
    return {
      firstName: field("firstName"),
      lastName: field("lastName"),
      email: field("email"),
      phone: field("phone"),
    };
  });
  return {
    id: row.id,
    matterId: null,
    revision: row.revision,
    property: row.manualPropertyAddress,
    agentId: row.manualAgentRosterId,
    agent: row.manualAgent?.name ?? null,
    clients: clients.map(htoClientName).filter(Boolean),
    side: row.manualSide,
    status,
    archived: false,
    actualCloseDate: row.manualCloseDate,
    contractCloseDate: row.manualContractClosingDate,
    scheduled: false,
    contractPrice: decimalCents(row.manualPriceCents),
    finalPrice:
      status === "closed"
        ? decimalCents(row.manualFinalSalePriceCents ?? row.manualPriceCents)
        : null,
    manual: { address: address.data, clients },
  };
}

export async function listTransactionView(
  actor: Principal,
  raw: unknown,
  operations: boolean,
  now = new Date(),
) {
  if (operations) assertCoordinator(actor);
  else if (actor.role !== "agent")
    throw new HttpError(
      403,
      "AGENT_REQUIRED",
      "This transaction history is available to agents.",
    );
  const filter = filters.parse(raw);
  const exporting = filter.export === "1";
  const today = civilDay(now);
  const year = Number(today.slice(0, 4));
  const lastMonth = new Date(today.slice(0, 7) + "-01T12:00:00Z");
  lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
  const prefixes = {
    this_month: today.slice(0, 7),
    last_month: lastMonth.toISOString().slice(0, 7),
    this_year: String(year),
    last_year: String(year - 1),
    all_time: "",
  };
  return prisma.$transaction(
    async (tx) => {
      const files = await tx.matter.findMany({
        where: {
          AND: [
            matterScope(actor),
            {
              stage: {
                in: [
                  "under_contract",
                  "closing",
                  "closed",
                  "terminated",
                  ...(!operations ? ["archived"] : []),
                ],
              },
            },
            { OR: [{ business: "weatherly" }, { business: null }] },
          ],
        },
        include,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      });
      const manual = operations
        ? await tx.htoClosing.findMany({
            where: { matterId: null },
            include: htoInclude,
            orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          })
        : [];
      const rows = [
        ...files
          .filter((file) => !fileReviewPending(file))
          .map((file) => fromMatter(file, operations && !exporting)),
        ...manual.map(fromManual).filter((row) => row !== null),
      ].filter((row) => !filter.agent || row.agentId === filter.agent);
      const active = rows.filter((row) => row.status === "under_contract");
      const historyPeriod = prefixes[filter.range];
      const productionPeriod = prefixes[filter.productionRange];
      const inPeriod = (date: string | null, prefix: string) =>
        !prefix || Boolean(date?.startsWith(prefix + "-"));
      const closed = rows.filter(
        (row) =>
          row.status === "closed" &&
          row.actualCloseDate &&
          inPeriod(row.actualCloseDate, productionPeriod),
      );
      const through = addCivilDays(today, 30);
      const search = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
      const matched = rows.filter(
        (row) =>
          (filter.status === "all" ||
            (!row.archived && row.status === filter.status)) &&
          (filter.side === "all" || row.side === filter.side) &&
          inPeriod(
            row.status === "closed"
              ? row.actualCloseDate
              : row.status === "under_contract"
                ? row.contractCloseDate
                : null,
            historyPeriod,
          ) &&
          search.every((term) =>
            [row.property, ...row.clients, ...(operations ? [row.agent] : [])]
              .join(" ")
              .toLowerCase()
              .includes(term),
          ),
      );
      const limit = 30;
      return {
        rows: exporting
          ? matched
          : matched.slice((filter.page - 1) * limit, filter.page * limit),
        page: filter.page,
        limit,
        total: matched.length,
        metrics: {
          closed: closed.length,
          volume: closed
            .reduce((sum, row) => sum + BigInt(row.finalPrice ?? 0), 0n)
            .toString(),
          active: active.length,
          closingSoon: active.filter(
            (row) =>
              row.contractCloseDate &&
              row.contractCloseDate >= today &&
              row.contractCloseDate <= through,
          ).length,
        },
        agents:
          operations && !exporting
            ? await tx.rosterAgent.findMany({
                where: { business: "weatherly", archivedAt: null },
                select: { id: true, name: true },
                orderBy: [{ name: "asc" }, { id: "asc" }],
              })
            : [],
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

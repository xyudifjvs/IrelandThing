import type { Prisma } from "@weatherly/db";
type Matter = Prisma.MatterGetPayload<object>;
type ChecklistShare = Prisma.ChecklistShareGetPayload<object>;
import { wallTimeInstants } from "./date-graph/calendar";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const civil = (value: unknown) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : null;
};
const instant = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : null;
export function portalDay(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (key: string) => parts.find((p) => p.type === key)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function addDays(day: string, days: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
/** Access includes the displayed final civil day, across daylight-saving changes. */
export function portalAccessThrough(
  day: string,
  days: number,
  timeZone: string,
) {
  const expiresOn = addDays(day, days);
  const at = wallTimeInstants(`${addDays(expiresOn, 1)}T00:00`, timeZone)[0];
  if (!at) throw new Error("The portal expiration date could not be resolved.");
  return { expiresAt: new Date(at), expiresOn };
}
export type ShareExpiry = {
  kind: "open" | "closed" | "terminated";
  expiresAt: Date | null;
  expiresOn: string | null;
  renewalKey: string | null;
  timeZone: string;
};

/** Read the original lifecycle evidence, not updatedAt or a scheduled closing deadline. */
export async function checklistShareExpiry(
  tx: Prisma.TransactionClient,
  matter: Matter,
  share: Pick<ChecklistShare, "expiresAt" | "renewedUntil" | "renewedFor">,
): Promise<ShareExpiry> {
  const timeZone = matter.deadlineTimeZone || "America/New_York";
  const details = record(matter.details);
  let closedAt = instant(record(details.closeOut).at);
  let terminatedAt = instant(record(details.termination).at);
  const reopenedAt = instant(record(details.reopened).at);
  let kind: ShareExpiry["kind"] =
    matter.stage === "closed"
      ? "closed"
      : matter.stage === "terminated"
        ? "terminated"
        : "open";
  let history: {
    action: string;
    createdAt: Date;
    details: Prisma.JsonValue;
  } | null = null;
  if (
    (kind === "closed" && !closedAt) ||
    (kind === "terminated" && !terminatedAt) ||
    matter.stage === "archived"
  ) {
    history = await tx.auditEvent.findFirst({
      where: {
        matterId: matter.id,
        entityType: "Matter",
        entityId: matter.id,
        OR: [
          { action: "matter.close_out" },
          { action: "matter.terminate" },
          ...["closed", "terminated"].map((stage) => ({
            action: "matter.updated",
            details: { path: ["changes", "stage"], equals: stage },
          })),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { action: true, createdAt: true, details: true },
    });
    if (history) {
      const terminated =
        history.action === "matter.terminate" ||
        record(record(history.details).changes).stage === "terminated";
      if (terminated) terminatedAt ||= history.createdAt.toISOString();
      else closedAt ||= history.createdAt.toISOString();
    }
  }
  // Archiving a finished file must not turn a finite link into permanent access.
  if (matter.stage === "archived") {
    const terminalAt = Math.max(
      Date.parse(closedAt || "") || 0,
      Date.parse(terminatedAt || "") || 0,
    );
    if (terminalAt > (Date.parse(reopenedAt || "") || 0))
      kind =
        (Date.parse(terminatedAt || "") || 0) >
        (Date.parse(closedAt || "") || 0)
          ? "terminated"
          : "closed";
    else if (!reopenedAt && civil(matter.actualClosingDate)) kind = "closed";
  }
  if (kind === "open")
    return {
      kind,
      expiresAt: null,
      expiresOn: null,
      renewalKey: null,
      timeZone,
    };
  const eventAt = kind === "closed" ? closedAt : terminatedAt;
  let day = kind === "closed" ? civil(matter.actualClosingDate) : null;
  if (!day && kind === "closed") {
    const closing = await tx.task.findFirst({
      where: { matterId: matter.id, stepKey: "closing" },
      select: { actualDate: true },
    });
    day = civil(closing?.actualDate);
  }
  if (!day && eventAt) day = portalDay(new Date(eventAt), timeZone);
  // Undated legacy terminal files keep their prior cutoff until explicitly renewed.
  const base = day
    ? portalAccessThrough(day, kind === "closed" ? 30 : 7, timeZone)
    : {
        expiresAt: share.expiresAt,
        expiresOn: portalDay(new Date(share.expiresAt.valueOf() - 1), timeZone),
      };
  const renewalKey = `${kind}:${eventAt || day || "legacy"}`;
  const expiresAt =
    share.renewedFor === renewalKey &&
    share.renewedUntil &&
    share.renewedUntil > base.expiresAt
      ? share.renewedUntil
      : base.expiresAt;
  return {
    kind,
    expiresAt,
    expiresOn: portalDay(new Date(expiresAt.valueOf() - 1), timeZone),
    renewalKey,
    timeZone,
  };
}

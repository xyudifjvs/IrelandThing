import type {
  ChecklistDateRule,
  DateValue,
} from "@weatherly/platform/handoff-contracts";
import { creationOffset } from "../../../../../../../packages/matters/src/checklist/seed";
import type { DateOffset } from "../../../../../../../packages/matters/src/date-graph/types";
import type { Review } from "./review-model";
import s from "./creation.module.css";

type Titles = ReadonlyMap<string, string>;

function describeOffset(raw: DateOffset, titles: Titles) {
  const offset = creationOffset(raw);
  const { anchor, amount, unit, counting, rollover } = offset;
  const title =
    anchor.kind === "acceptance"
      ? "acceptance"
      : (titles.get(anchor.key) ?? anchor.key.replaceAll("_", " "));
  const base = anchor.kind === "actual" ? `actual ${title} date` : title;
  const count = Math.abs(amount);
  const type =
    counting === "business"
      ? "business"
      : unit === "days"
        ? "calendar"
        : "elapsed";
  const duration = `${count} ${type} ${count === 1 ? unit.slice(0, -1) : unit}`;
  const when =
    count === 0
      ? `same ${unit === "days" ? "day" : "time"} as ${base}`
      : `${duration} ${amount < 0 ? "before" : "after"} ${base}`;
  const shift =
    rollover === "next_workday"
      ? ", moving forward to a workday if needed"
      : rollover === "previous_workday"
        ? ", moving back to a workday if needed"
        : "";
  return when + shift;
}

export function LinkedDeadline({
  rule,
  titles,
  due,
  timeZone,
  windowStart,
}: {
  rule: Exclude<ChecklistDateRule, { kind: "fixed" }>;
  titles: Titles;
  due: DateValue | null | undefined;
  timeZone: string | null | undefined;
  windowStart: boolean;
}) {
  const offsets = rule.kind === "relative" ? [rule.offset] : rule.offsets;
  const description = offsets
    .map((offset) => describeOffset(offset, titles))
    .join(" or ");
  const defaults = new Set<string>();
  for (const offset of offsets) {
    if (offset.counting === "unspecified")
      defaults.add(offset.unit === "days" ? "calendar days" : "elapsed hours");
    if (offset.rollover === "unspecified")
      defaults.add("no weekend or holiday shift");
  }
  const needsEvent = offsets.some((offset) => offset.anchor.kind === "actual");
  const needsReceipt = offsets.some(
    ({ anchor }) =>
      anchor.kind === "actual" && anchor.key === "condo_hoa_docs_provided",
  );
  const waiting = offsets.some(
    (offset) => offset.unit === "hours" && offset.counting === "business",
  )
    ? "Business hours need a working-hours schedule."
    : needsReceipt
      ? "Waiting for the actual HOA document receipt date."
      : needsEvent
        ? "Waiting for the actual event."
        : offsets.some((offset) => offset.unit === "hours")
          ? "Waiting for an exact start time."
          : "Waiting for the start date.";
  return (
    <small className={s.linkedDeadline}>
      <strong>
        {!due ? "Pending" : windowStart ? "Window opens" : "Calculated"}
      </strong>
      {" · "}
      {rule.kind === "earliest" && "earlier of "}
      {description}.
      {due?.instant &&
        timeZone &&
        ` Due at ${new Intl.DateTimeFormat("en-US", {
          timeZone,
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(due.instant))}.`}
      {!due && " " + waiting}
      {due && needsEvent && (
        <span>
          {needsReceipt
            ? "This is the latest possible deadline. It may move earlier when HOA document receipt is recorded."
            : "This is an upper bound. The deadline may move earlier when the event is recorded."}
        </span>
      )}
      {defaults.size > 0 && (
        <span>Uses {Array.from(defaults).join(" and ")} by default.</span>
      )}
    </small>
  );
}

export function DateEvidence({
  evidence,
  review,
}: {
  evidence?: { versionId: string; page: number; quote: string };
  review: Review;
}) {
  if (!evidence) return null;
  const source = review.sources.find(
    (item) => item.versionId === evidence.versionId,
  );
  if (!source) return null;
  const name = review.documents.find(
    (item) => item.id === source.documentId,
  )?.name;
  return (
    <details className={s.dateEvidence}>
      <summary>Contract text · page {evidence.page}</summary>
      <blockquote>{evidence.quote}</blockquote>
      <a
        href={`/api/v1/documents/${encodeURIComponent(source.documentId)}/view?versionId=${encodeURIComponent(source.versionId)}#page=${evidence.page}`}
        target="_blank"
        rel="noreferrer"
      >
        {name || "View document"}
      </a>
    </details>
  );
}

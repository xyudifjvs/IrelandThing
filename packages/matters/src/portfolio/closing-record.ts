import { validDate } from "@weatherly/platform";
import { projectTaskFields } from "../projections/task-fields";
import {
  object,
  portfolioMilestones,
  type MilestoneMatter,
} from "./milestones";

/** Keep storage and access rules on the original stage. Translate labels only. */
export function archivedOutcome(
  file: Pick<MilestoneMatter, "stage" | "details" | "actualClosingDate">,
) {
  if (file.stage !== "archived") return file.stage;
  if (file.actualClosingDate) return "closed";
  const details = object(file.details);
  const termination = object(details.termination).at;
  const closeOut = object(details.closeOut).at;
  // Older archived files without lifecycle evidence belong to Files → Closed.
  return typeof termination === "string" &&
    (typeof closeOut !== "string" || termination > closeOut)
    ? "terminated"
    : "closed";
}

export function closingRecord(file: MilestoneMatter) {
  const status = archivedOutcome(file);
  const task =
    file.tasks.find((step) => step.stepKey === "closing") ??
    (file.checklistVersion === null
      ? file.tasks.find((step) =>
          /^(closing|closing date)$/i.test(step.title.trim()),
        )
      : undefined);
  const savedDue =
    task?.status === "proposed" ||
    task?.status === "not_applicable" ||
    task?.status === "not_needed"
      ? null
      : task?.dueDate;
  const contractCloseDate =
    (savedDue && validDate(savedDue) ? savedDue : null) ??
    file.deadlines.find(
      (deadline) =>
        deadline.status === "confirmed" &&
        Boolean(deadline.date && validDate(deadline.date)) &&
        /^(closing|closing date)$/i.test(deadline.label.trim()),
    )?.date ??
    null;
  const actualCloseDate =
    status === "closed"
      ? ([file.actualClosingDate, task?.actualDate].find(
          (value) => value && validDate(value),
        ) ?? null)
      : null;
  const appointment = task && projectTaskFields(task).appointmentAt;
  const scheduled =
    (status === "under_contract" || status === "closing") &&
    Boolean(appointment && Number.isFinite(Date.parse(appointment)));
  return { contractCloseDate, actualCloseDate, scheduled };
}

export function nextTransactionDeadline(file: MilestoneMatter) {
  return (
    portfolioMilestones(file, false, false, new Map(), {
      hideSkippedDeadlines: true,
    }).events.find((event) => event.kind !== "appointment") ?? null
  );
}

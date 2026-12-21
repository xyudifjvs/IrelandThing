import { dateDisplayWording } from "../../../../../../packages/matters/src/checklist/display";
import {
  clientStepKey,
  selectClientTimeline,
} from "../../../../../../packages/matters/src/projections/client-timeline-layout";
import type { Matter } from "../../../(workspace)/workspace/_components/data";

export type PortalTask = {
  id: string;
  title: string;
  status: string;
  dueDate?: string | null;
  dueAt?: string | null;
  stepKey?: string | null;
  kind?: string;
  scheduled?: boolean;
  appointmentAt?: string | null;
  appointmentPlace?: string;
  appointmentTimeZone?: string;
  note?: string;
  dateLabel?: string;
  moneyLine?: string;
};

export type PortalPerson = {
  id: string;
  name: string;
  role: string;
  email?: string | null;
  phone?: string | null;
};

export type PortalDocument = {
  id: string;
  name?: string;
  filename?: string;
  mimeType?: string;
  createdAt?: string;
};

export type FileService = {
  name: string;
  amountCents: number;
  currency: string;
};

export type PortalFile = Omit<Matter, "tasks" | "documents"> & {
  coordinatorEmail?: string;
  businessEmail?: string;
  displayStage?: string;
  hasCompliance?: boolean;
  business?: string;
  closedOn?: string | null;
  clientNames?: string[];
  documents?: PortalDocument[];
  people?: PortalPerson[];
  tasks?: PortalTask[];
  service?: FileService;
};

export type PortalRole = "agent" | "client";
export type FileGroup = "active" | "closed" | "terminated";

export const activeStage = (stage?: string) =>
  stage === "under_contract" || stage === "closing" || stage === "listing";

export function fileGroup(stage?: string): FileGroup {
  if (stage === "terminated") return "terminated";
  return stage === "closed" || stage === "archived" ? "closed" : "active";
}

export function completed(task: PortalTask) {
  return task.status === "completed" || task.status === "signed";
}

export function notNeeded(task: PortalTask) {
  return task.status === "not_applicable" || task.status === "not_needed";
}

export function fileAddress(file: PortalFile) {
  return (
    file.propertyAddress || file.title || file.address || "Address pending"
  );
}

export function agentDisplayStage(file: Pick<PortalFile, "stage" | "displayStage">) {
  return file.displayStage ?? (file.stage === "archived" ? "closed" : file.stage);
}

export function fileStatus(stage?: string) {
  switch (stage) {
    case "pending_review":
      return "New contract · Intake received";
    case "under_contract":
    case "closing":
      return "Under contract · File created";
    case "listing":
      return "File created";
    case "closed":
      return "Closed";
    case "terminated":
      return "Terminated";
    case "archived":
      return "Archived";
    default:
      return "File created";
  }
}

function dateTime(value: string, options: Intl.DateTimeFormatOptions) {
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const instant = new Date(dayOnly ? value + "T12:00:00Z" : value);
  if (Number.isNaN(instant.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: dayOnly ? "UTC" : "America/New_York",
    ...options,
  }).format(instant);
}

export function shortDate(value?: string | null, year = false) {
  if (!value) return "";
  return dateTime(value, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
  });
}

function appointmentTime(task: PortalTask) {
  if (!task.appointmentAt) return "";
  return dateTime(task.appointmentAt, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

export function appointment(task: PortalTask) {
  return [appointmentTime(task), task.appointmentPlace]
    .filter(Boolean)
    .join(" · ");
}

/** The API supplies exact display wording or a client-specific By date label. */
export function clientStepDate(task: PortalTask) {
  if (task.dateLabel) return dateDisplayWording(task.dateLabel);
  const match = task.dueDate?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match
    ? `By ${Number(match[2])}/${Number(match[3])}/${match[1].slice(-2)}`
    : "";
}

export function clientTimelineTasks(
  tasks: readonly PortalTask[],
  side?: string,
) {
  return portalTimelineOrder(
    selectClientTimeline(
      tasks.filter(
        (task) => !notNeeded(task) && task.kind !== "client_request",
      ),
      side,
    ),
  );
}

/** Use saved civil dates only; display wording and appointments are not deadlines. */
export function realDueDate(task: PortalTask) {
  const date = task.dueDate;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const instant = new Date(`${date}T12:00:00Z`);
  return Number.isFinite(instant.valueOf()) &&
    instant.toISOString().slice(0, 10) === date
    ? date
    : null;
}

/**
 * Input is process order. Pre-Approval/Proof of Funds stays first. The two
 * visible HOA steps form a Provision → Review group, dated by its earliest
 * saved deadline. Other dated groups sort stably; undated groups retain their
 * process slots before their next dated neighbor. Closing/Possession stay last.
 */
export function portalTimelineOrder(tasks: readonly PortalTask[]) {
  const firstKey = "preapproval_pof";
  const tailKeys = ["closing", "possession"];
  const body = tasks.filter(
    (task) => ![firstKey, ...tailKeys].includes(clientStepKey(task) || ""),
  );
  const hoaKeys = ["condo_hoa_docs_provided", "condo_hoa_doc_review"];
  const hoaRows = hoaKeys.flatMap((key) =>
    body.filter((task) => clientStepKey(task) === key),
  );
  const pairHoa = hoaKeys.every((key) =>
    hoaRows.some((task) => clientStepKey(task) === key),
  );
  const groups: { rows: PortalTask[]; date: string | null }[] = [];
  let addedHoa = false;
  for (const task of body) {
    const isHoa = pairHoa && hoaKeys.includes(clientStepKey(task) || "");
    if (isHoa && addedHoa) continue;
    const rows = isHoa ? hoaRows : [task];
    if (isHoa) addedHoa = true;
    groups.push({
      rows,
      date:
        rows
          .map(realDueDate)
          .filter((date): date is string => date !== null)
          .sort()[0] ?? null,
    });
  }
  const dated = groups
    .filter((group) => group.date)
    .sort((a, b) => a.date!.localeCompare(b.date!));
  const slots: (typeof groups)[] = Array.from(
    { length: dated.length + 1 },
    () => [],
  );
  const positions = new Map(dated.map((group, index) => [group, index]));
  let slot = 0;
  for (let index = 0; index < groups.length; index++) {
    if (groups[index].date) continue;
    const next = groups.slice(index + 1).find((group) => group.date);
    slot = Math.max(slot, next ? positions.get(next)! : dated.length);
    slots[slot].push(groups[index]);
  }
  return [
    ...tasks.filter((task) => clientStepKey(task) === firstKey),
    ...dated.flatMap((group, index) => [
      ...slots[index].flatMap((entry) => entry.rows),
      ...group.rows,
    ]),
    ...slots[dated.length].flatMap((group) => group.rows),
    ...tailKeys.flatMap((key) =>
      tasks.filter((task) => clientStepKey(task) === key),
    ),
  ];
}

/** Select from this portal's visible timeline; Closing and Possession wait for earlier work. */
export function nextDatedSteps(tasks: readonly PortalTask[] = []) {
  const rows = portalTimelineOrder(tasks);
  const unfinished = (task: PortalTask) => !completed(task) && !notNeeded(task);
  const open = rows.filter(unfinished);
  const dated = rows.filter((task, index) => {
    if (!unfinished(task) || !realDueDate(task)) return false;
    const key = clientStepKey(task);
    return (
      !["closing", "possession"].includes(key || "") ||
      !rows.slice(0, index).some(unfinished)
    );
  });
  const firstDate = dated.map((task) => realDueDate(task)!).sort()[0];
  return firstDate
    ? dated.filter((task) => realDueDate(task) === firstDate)
    : open.slice(0, 1);
}

/** Keep saved display text; undated update milestones still have useful next-step wording. */
export function nextStepDate(task: PortalTask) {
  return clientStepDate(task) || clientStepDetail(task);
}

export function clientStepDetail(task: PortalTask, side?: string) {
  const key = clientStepKey(task);
  return !completed(task) &&
    ["appraisal_ordered", "appraisal", "clear_to_close"].includes(key || "")
    ? "Update to come"
    : clientStepDate(task);
}

export function clientAppointment(task: PortalTask) {
  if (!task.appointmentAt) return "Scheduled details to come";
  const instant = new Date(task.appointmentAt);
  if (!Number.isFinite(instant.valueOf())) return "Scheduled details to come";
  const timeZone = task.appointmentTimeZone || "America/New_York";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(instant);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(instant);
  return [`Scheduled for ${day} at ${time}`, task.appointmentPlace]
    .filter(Boolean)
    .join(" · ");
}

export function clientScheduledStep(task: PortalTask, side?: string) {
  const key = clientStepKey(task);
  return (
    ["inspections", "final_walkthrough", "closing"].includes(key || "") ||
    (side === "seller" && key === "appraisal_ordered" && completed(task))
  );
}

export function scheduledStep(task: PortalTask) {
  const key =
    task.stepKey ||
    task.title
      .trim()
      .toLowerCase()
      .replace(/[^a-z]+/g, "_");
  return key === "closing" || key === "final_walkthrough";
}

export function closingTask(tasks?: readonly PortalTask[]) {
  return (
    tasks?.find((task) => task.stepKey === "closing") ??
    tasks?.find((task) => task.title.trim().toLowerCase() === "closing")
  );
}

export function displayLabel(value?: string) {
  return (value || "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function emailLink(email?: string | null) {
  if (!email || !/^[^\s@?:&#]+@[^\s@?:&#]+$/.test(email)) return null;
  return "mailto:" + encodeURIComponent(email).replace(/%40/g, "@");
}

export function money(amountCents: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: amountCents % 100 ? 2 : 0,
    minimumFractionDigits: amountCents % 100 ? 2 : 0,
  }).format(amountCents / 100);
}

export type FeeSummary = {
  name: string;
  amountCents: number | null;
  currency: string | null;
  status: string;
  paidAt: string | null;
};

export type FileSummary = {
  matterId: string;
  propertyAddress: string;
  service: FeeSummary | null;
  gift: FeeSummary | null;
};

export function feeStatus(fee: FeeSummary) {
  if (fee.paidAt && ["paid", "ordered", "delivered"].includes(fee.status))
    return `Paid ${shortDate(fee.paidAt, true)}`;
  switch (fee.status) {
    case "due_at_closing":
      return "Due at closing";
    case "awaiting_quote":
      return "Price to come";
    case "awaiting_payment":
    case "pending":
      return "Awaiting payment";
    default:
      return displayLabel(fee.status);
  }
}

/** Agent-only presentation: full working order, without changing the client rules. */
export function agentStepDetail(task: PortalTask) {
  const key = clientStepKey(task);
  return !completed(task) &&
    ["appraisal_ordered", "appraisal", "clear_to_close"].includes(key || "")
    ? "Update to come"
    : clientStepDate(task);
}
export function agentShowsAppointment(task: PortalTask) {
  const key = clientStepKey(task);
  if (key === "appraisal_ordered")
    return (
      completed(task) &&
      !!task.appointmentAt &&
      Number.isFinite(new Date(task.appointmentAt).valueOf())
    );
  return (
    !completed(task) &&
    ["inspections", "final_walkthrough", "closing"].includes(key || "")
  );
}

export type TodoLink = {
  kind: "checklist" | "compliance";
  id: string;
  side?: "buyer" | "seller";
};
export type Todo = {
  id: string;
  matterId: string | null;
  body: string;
  completedAt: string | null;
  createdAt: string;
  dueDate: string | null;
  recurringId?: string | null;
  occurrenceWeek?: string | null;
  generalTemplateId?: string | null;
  recurringDueAt?: string | null;
  pinned: boolean;
  revision: number;
  link: (TodoLink & { label: string }) | null;
  matter: {
    propertyAddress: string;
    deadlineTimeZone?: string | null;
    stage?: string;
  } | null;
};
export type TodoPage = {
  items: Todo[];
  total: number;
  nextCursor: string | null;
};
export const todoGroups = [
  "Overdue",
  "Due this week",
  "Later",
  "No date",
] as const;
export function todoToday(
  now = new Date(),
  zone: string | null | undefined = "America/New_York",
) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone || "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
export function todoDays(date: string, today: string) {
  return Math.round(
    (Date.parse(date + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) /
      86400000,
  );
}
export function todoGroup(
  item: Pick<Todo, "dueDate" | "matter">,
  now = new Date(),
): (typeof todoGroups)[number] {
  if (!item.dueDate) return "No date";
  const today = todoToday(now, item.matter?.deadlineTimeZone),
    days = todoDays(item.dueDate, today);
  if (days < 0) return "Overdue";
  const weekday = new Date(today + "T12:00:00Z").getUTCDay();
  return days <= (7 - weekday) % 7 ? "Due this week" : "Later";
}
export function todoUrgency(
  item: Pick<Todo, "dueDate" | "matter" | "recurringDueAt">,
  now = new Date(),
) {
  if (item.recurringDueAt && Date.parse(item.recurringDueAt) < now.valueOf())
    return "overdue";
  if (!item.dueDate) return "";
  const days = todoDays(
    item.dueDate,
    todoToday(now, item.matter?.deadlineTimeZone),
  );
  return days < 0 ? "overdue" : days <= 3 ? "soon" : "";
}
export function todoDate(date: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
}

import { prisma, type Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import {
  civilScheduleDate,
  reminderLocalClock,
} from "../../../communications/src/private-reminder/schedule";

const schema = z
  .object({
    name: z.string().trim().min(1).max(250),
    weekday: z.number().int().min(0).max(6),
    localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    templateId: z.string().min(1).nullable().default(null),
    enabled: z.boolean().default(true),
  })
  .strict();
const zone = "America/New_York";
export function addWeekDays(day: string, days: number) {
  return new Date(Date.parse(day + "T12:00:00Z") + days * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function mondayOf(now: Date) {
  const d = reminderLocalClock(now, zone).dateKey;
  return addWeekDays(d, -((new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7));
}
export function recurringDate(
  week: string,
  weekday: number,
  localTime: string,
) {
  return civilScheduleDate(addWeekDays(week, (weekday + 6) % 7), {
    timeZone: zone,
    localTime,
    weekdays: [weekday],
  });
}
async function templateCheck(
  tx: Prisma.TransactionClient,
  templateId: string | null,
) {
  if (
    templateId &&
    !(await tx.communicationTemplate.findFirst({
      where: { id: templateId, side: "general", active: true },
      select: { id: true },
    }))
  )
    throw new HttpError(
      422,
      "GENERAL_TEMPLATE_REQUIRED",
      "Choose an active General template.",
    );
}
export async function listRecurring(actor: Principal) {
  assertCoordinator(actor);
  return prisma.recurringTodo.findMany({
    where: { ownerId: actor.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}
export async function saveRecurring(
  actor: Principal,
  raw: unknown,
  id?: string,
  now = new Date(),
) {
  assertCoordinator(actor);
  const parsed = id
    ? schema
        .extend({ expectedRevision: z.number().int().positive() })
        .parse(raw)
    : { ...schema.parse(raw), expectedRevision: undefined };
  const { expectedRevision, ...input } = parsed;
  const week = mondayOf(now);
  return prisma.$transaction(async (tx) => {
    await templateCheck(tx, input.templateId);
    if (!id)
      return tx.recurringTodo.create({
        data: {
          ...input,
          ownerId: actor.id,
          startWeek: week,
          activatedAt: now,
        },
      });
    await tx.$queryRaw`SELECT id FROM "RecurringTodo" WHERE id = ${id} FOR UPDATE`;
    let old = await tx.recurringTodo.findFirst({
      where: { id, ownerId: actor.id },
    });
    if (!old || old.revision !== expectedRevision)
      throw new HttpError(
        409,
        "RECURRING_CHANGED",
        "This recurring to-do changed. Refresh and try again.",
      );
    if (old.effectiveWeek && old.effectiveWeek <= week)
      old = await tx.recurringTodo.update({
        where: { id },
        data: {
          weekday: old.pendingWeekday!,
          localTime: old.pendingTime!,
          pendingWeekday: null,
          pendingTime: null,
          effectiveWeek: null,
        },
      });
    const scheduleChanged =
      input.weekday !== (old.pendingWeekday ?? old.weekday) ||
      input.localTime !== (old.pendingTime ?? old.localTime);
    const { weekday, localTime, ...rest } = input;
    const row = await tx.recurringTodo.update({
      where: { id },
      data: {
        ...rest,
        ...(scheduleChanged
          ? {
              pendingWeekday: weekday,
              pendingTime: localTime,
              effectiveWeek: addWeekDays(week, 7),
            }
          : {}),
        ...(!old.enabled && input.enabled
          ? { activatedAt: now, startWeek: week, lastWeek: null }
          : {}),
        revision: { increment: 1 },
      },
    });
    await tx.privateTodo.updateMany({
      where: { ownerId: actor.id, recurringId: id, completedAt: null },
      data: {
        body: input.name,
        generalTemplateId: input.templateId,
        revision: { increment: 1 },
      },
    });
    return row;
  });
}
export async function deleteRecurring(
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision } = z
    .object({ expectedRevision: z.number().int().positive() })
    .strict()
    .parse(raw);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "RecurringTodo" WHERE id=${id} FOR UPDATE`;
    const old = await tx.recurringTodo.findFirst({
      where: { id, ownerId: actor.id, revision: expectedRevision },
    });
    if (!old)
      throw new HttpError(
        409,
        "RECURRING_CHANGED",
        "This recurring to-do changed. Refresh and try again.",
      );
    await tx.privateTodo.deleteMany({
      where: { ownerId: actor.id, recurringId: id, completedAt: null },
    });
    await tx.recurringTodo.delete({ where: { id } });
    return { deleted: true };
  });
}
/** Creates private tasks only. No delivery job or reminder email is ever enqueued. */
export async function materializeRecurringTodos(
  ownerId?: string,
  now = new Date(),
) {
  const patterns = await prisma.recurringTodo.findMany({
    where: { enabled: true, ...(ownerId ? { ownerId } : {}) },
    select: { id: true },
  });
  let count = 0;
  for (const { id } of patterns)
    count += await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "RecurringTodo" WHERE id=${id} FOR UPDATE`;
      const r = await tx.recurringTodo.findUnique({ where: { id } });
      if (!r?.enabled) return 0;
      if (
        !(await tx.user.findFirst({
          where: { id: r.ownerId, role: "coordinator" },
          select: { id: true },
        }))
      )
        return 0;
      const current = mondayOf(now);
      let week = r.lastWeek ? addWeekDays(r.lastWeek, 7) : r.startWeek;
      let lastWeek = r.lastWeek,
        created = 0;
      for (
        let n = 0;
        week <= current && n < 104;
        n++, week = addWeekDays(week, 7)
      ) {
        const pending = !!r.effectiveWeek && week >= r.effectiveWeek;
        const due = recurringDate(
          week,
          pending ? r.pendingWeekday! : r.weekday,
          pending ? r.pendingTime! : r.localTime,
        );
        if (due > now) break;
        if (due >= r.activatedAt) {
          const made = await tx.privateTodo.createMany({
            data: {
              ownerId: r.ownerId,
              body: r.name,
              recurringId: r.id,
              occurrenceWeek: week,
              dueDate: reminderLocalClock(due, zone).dateKey,
              recurringDueAt: due,
              generalTemplateId: r.templateId,
            },
            skipDuplicates: true,
          });
          created += made.count;
        }
        lastWeek = week;
      }
      const promote = !!r.effectiveWeek && current >= r.effectiveWeek;
      await tx.recurringTodo.update({
        where: { id },
        data: {
          lastWeek,
          ...(promote
            ? {
                weekday: r.pendingWeekday!,
                localTime: r.pendingTime!,
                pendingWeekday: null,
                pendingTime: null,
                effectiveWeek: null,
              }
            : {}),
        },
      });
      return created;
    });
  return { created: count };
}

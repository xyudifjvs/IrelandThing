import { materializeRecurringTodos } from "./recurring";
import { prisma, type Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { requireMatter } from "../access";

import {
  complianceFolders,
  type ComplianceSideState,
} from "../compliance/model";

const idSchema = z.string().trim().min(1).max(200);
const revisionSchema = z.number().int().positive();
const scopeSchema = z.object({ matterId: idSchema.optional() }).strict();
const todoSelection = {
  id: true,
  matterId: true,
  body: true,
  completedAt: true,
  revision: true,
  createdAt: true,
  dueDate: true,
  pinned: true,
  linkKind: true,
  linkId: true,
  linkSide: true,
  recurringId: true,
  occurrenceWeek: true,
  generalTemplateId: true,
  recurringDueAt: true,
  matter: {
    select: {
      propertyAddress: true,
      deadlineTimeZone: true,
      stage: true,
      side: true,
    },
  },
} as const;

const changed = () =>
  new HttpError(
    409,
    "PRIVATE_NOTE_CHANGED",
    "This item changed. Refresh and try again.",
  );

const activeStages = ["under_contract", "closing", "listing"];
const linkSchema = z
  .object({
    kind: z.enum(["checklist", "compliance"]),
    id: idSchema,
    side: z.enum(["buyer", "seller"]).optional(),
  })
  .strict();
const dueSchema = z.iso.date().nullable().optional();
type Selected = Prisma.PrivateTodoGetPayload<{ select: typeof todoSelection }>;
async function projectTodos(tx: Prisma.TransactionClient, rows: Selected[]) {
  const taskIds = rows
    .filter((r) => r.linkKind === "checklist" && r.linkId)
    .map((r) => r.linkId!);
  const tasks = await tx.task.findMany({
    where: { id: { in: taskIds } },
    select: { id: true, matterId: true, title: true },
  });
  const matterIds = [
    ...new Set(
      rows
        .filter((r) => r.linkKind === "compliance" && r.matterId)
        .map((r) => r.matterId!),
    ),
  ];
  const saved = await tx.matterCompliance.findMany({
    where: { matterId: { in: matterIds } },
  });
  return rows.map(({ linkKind, linkId, linkSide, ...r }) => {
    let link: {
      kind: "checklist" | "compliance";
      id: string;
      side?: "buyer" | "seller";
      label: string;
    } | null = null;
    if (linkKind === "checklist") {
      const task = tasks.find(
        (t) => t.id === linkId && t.matterId === r.matterId,
      );
      if (task) link = { kind: "checklist", id: task.id, label: task.title };
    }
    if (
      linkKind === "compliance" &&
      (linkSide === "buyer" || linkSide === "seller") &&
      r.matter?.side === linkSide
    ) {
      const state = saved.find((v) => v.matterId === r.matterId)?.state as
        Record<string, ComplianceSideState> | undefined;
      const row = complianceFolders(linkSide, state?.[linkSide])
        .flatMap((f) => f.items)
        .find((v) => v.id === linkId);
      if (row)
        link = {
          kind: "compliance",
          id: row.id,
          side: linkSide,
          label: row.name,
        };
    }
    return { ...r, link };
  });
}
export async function listPrivateTodos(actor: Principal, input: unknown) {
  assertCoordinator(actor);
  const { matterId, cursor, limit, view } = scopeSchema
    .extend({
      cursor: idSchema.optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      view: z.enum(["all", "open", "file"]).default("all"),
    })
    .parse(input);
  if (view === "file" && !matterId)
    throw new HttpError(422, "FILE_REQUIRED", "Choose a file.");
  await materializeRecurringTodos(actor.id);
  const where: Prisma.PrivateTodoWhereInput = {
    ownerId: actor.id,
    ...(matterId ? { matterId } : {}),
    ...(view === "open"
      ? {
          completedAt: null,
          pinned: false,
          OR: [
            { matter: { stage: { in: activeStages } } },
            { recurringId: { not: null } },
          ],
        }
      : {}),
  };
  return prisma.$transaction(async (tx) => {
    if (
      cursor &&
      !(await tx.privateTodo.findFirst({
        where: { ...where, id: cursor },
        select: { id: true },
      }))
    )
      throw new HttpError(
        404,
        "PRIVATE_NOTE_NOT_FOUND",
        "This item is no longer available.",
      );
    const items = await tx.privateTodo.findMany({
      where,
      select: todoSelection,
      orderBy:
        view === "open"
          ? [
              { dueDate: { sort: "asc", nulls: "last" } },
              { createdAt: "asc" },
              { id: "asc" },
            ]
          : view === "file"
            ? [{ pinned: "desc" }, { createdAt: "desc" }, { id: "desc" }]
            : [{ createdAt: "desc" }, { id: "desc" }],
      ...(view !== "all"
        ? {}
        : {
            take: limit + 1,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          }),
    });
    return {
      items: await projectTodos(
        tx,
        view !== "all" ? items : items.slice(0, limit),
      ),
      total: await tx.privateTodo.count({ where }),
      nextCursor:
        view === "all" && items.length > limit ? items[limit - 1].id : null,
    };
  });
}
export async function addPrivateTodo(actor: Principal, input: unknown) {
  assertCoordinator(actor);
  const { body, matterId, dueDate, link } = scopeSchema
    .extend({
      body: z.string().trim().min(1).max(5000),
      dueDate: dueSchema,
      link: linkSchema.optional(),
    })
    .parse(input);
  return prisma.$transaction(async (tx) => {
    const matter = matterId
      ? await requireMatter(actor, matterId, true, tx)
      : null;
    if (matter && !activeStages.includes(matter.stage))
      throw new HttpError(
        409,
        "INACTIVE_FILE",
        "Choose an active transaction for this item.",
      );
    if (link) {
      if (!matter)
        throw new HttpError(
          422,
          "INVALID_TODO_LINK",
          "Choose a file for the link.",
        );
      if (link.kind === "checklist") {
        if (
          !(await tx.task.findFirst({
            where: { id: link.id, matterId: matter.id },
          }))
        )
          throw new HttpError(
            422,
            "INVALID_TODO_LINK",
            "This step is unavailable.",
          );
      } else {
        if (link.side !== matter.side)
          throw new HttpError(
            422,
            "INVALID_TODO_LINK",
            "This compliance row is unavailable.",
          );
        const saved = await tx.matterCompliance.findUnique({
            where: { matterId: matter.id },
          }),
          state = saved?.state as
            Record<string, ComplianceSideState> | undefined;
        if (
          !complianceFolders(link.side!, state?.[link.side!]).some((f) =>
            f.items.some((r) => r.id === link.id),
          )
        )
          throw new HttpError(
            422,
            "INVALID_TODO_LINK",
            "This compliance row is unavailable.",
          );
      }
    }
    const row = await tx.privateTodo.create({
      data: {
        ownerId: actor.id,
        matterId,
        body,
        dueDate,
        linkKind: link?.kind,
        linkId: link?.id,
        linkSide: link?.kind === "compliance" ? link.side : null,
      },
      select: todoSelection,
    });
    return (await projectTodos(tx, [row]))[0];
  });
}
export async function setPrivateTodoCompletion(
  actor: Principal,
  id: string,
  input: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision, completed, pinned } = z
    .object({
      expectedRevision: revisionSchema,
      completed: z.boolean().optional(),
      pinned: z.boolean().optional(),
    })
    .strict()
    .refine(
      (v) => v.completed !== undefined || v.pinned !== undefined,
      "Choose a change.",
    )
    .parse(input);
  return prisma.$transaction(async (tx) => {
    const result = await tx.privateTodo.updateMany({
      where: {
        id,
        ownerId: actor.id,
        revision: expectedRevision,
        ...(completed !== undefined ? { pinned: false } : {}),
      },
      data: {
        ...(completed !== undefined
          ? { completedAt: completed ? new Date() : null }
          : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        revision: { increment: 1 },
      },
    });
    if (!result.count) throw changed();
    return (
      await projectTodos(tx, [
        await tx.privateTodo.findUniqueOrThrow({
          where: { id },
          select: todoSelection,
        }),
      ])
    )[0];
  });
}

export async function removePrivateTodo(
  actor: Principal,
  id: string,
  input: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision } = z
    .object({ expectedRevision: revisionSchema })
    .strict()
    .parse(input);
  const result = await prisma.privateTodo.deleteMany({
    where: { id, ownerId: actor.id, revision: expectedRevision },
  });
  if (!result.count) throw changed();
  return { removed: true };
}

export async function clearCompletedPrivateTodos(
  actor: Principal,
  input: unknown,
) {
  assertCoordinator(actor);
  const { matterId } = scopeSchema.parse(input);
  const { count } = await prisma.privateTodo.deleteMany({
    where: {
      ownerId: actor.id,
      completedAt: { not: null },
      pinned: false,
      ...(matterId ? { matterId } : {}),
    },
  });
  return { removed: count };
}

const scratchpadSelection = { body: true, revision: true } as const;
const scratchpadOwner = z.object({ expectedOwnerId: idSchema.optional() });

function assertScratchpadOwner(
  actor: Principal,
  expectedOwnerId: string | undefined,
) {
  if (expectedOwnerId && expectedOwnerId !== actor.id) {
    throw new HttpError(
      409,
      "SCRATCHPAD_OWNER_CHANGED",
      "The signed-in account changed. Reopen My notes to continue.",
    );
  }
}

export async function readPrivateScratchpad(
  actor: Principal,
  input: unknown = {},
) {
  assertCoordinator(actor);
  const { expectedOwnerId } = scratchpadOwner.parse(input);
  assertScratchpadOwner(actor, expectedOwnerId);
  return (
    (await prisma.privateScratchpad.findUnique({
      where: { ownerId: actor.id },
      select: scratchpadSelection,
    })) ?? { body: "", revision: 0 }
  );
}

export async function savePrivateScratchpad(actor: Principal, input: unknown) {
  assertCoordinator(actor);
  const { body, expectedRevision, expectedOwnerId } = scratchpadOwner
    .extend({
      body: z.string().max(50000),
      expectedRevision: z.number().int().nonnegative(),
    })
    .strict()
    .parse(input);
  assertScratchpadOwner(actor, expectedOwnerId);
  return prisma.$transaction(async (tx) => {
    const result =
      expectedRevision === 0
        ? await tx.privateScratchpad.createMany({
            data: { ownerId: actor.id, body },
            skipDuplicates: true,
          })
        : await tx.privateScratchpad.updateMany({
            where: { ownerId: actor.id, revision: expectedRevision },
            data: { body, revision: { increment: 1 } },
          });
    if (!result.count) {
      throw new HttpError(
        409,
        "SCRATCHPAD_CHANGED",
        "My notes changed in another window. Your draft is preserved.",
      );
    }
    return tx.privateScratchpad.findUniqueOrThrow({
      where: { ownerId: actor.id },
      select: scratchpadSelection,
    });
  });
}

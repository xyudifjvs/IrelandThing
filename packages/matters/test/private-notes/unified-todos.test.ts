import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  addPrivateTodo,
  listPrivateTodos,
  setPrivateTodoCompletion,
  clearCompletedPrivateTodos,
  removePrivateTodo,
} from "../../src/private-notes/service";
import { getCompliance, updateCompliance } from "../../src/compliance/service";
import { deleteTask } from "../../src/commands/tasks";
import { todoGroup, todoUrgency } from "../../src/private-notes/todo-model";
const actor: Principal = {
  id: randomUUID(),
  email: "synthetic-todos-" + randomUUID() + "@example.test",
  name: "Synthetic to-do owner",
  role: "coordinator",
  sessionId: "synthetic",
};
const matterIds: string[] = [];
beforeAll(async () => {
  await prisma.user.create({
    data: {
      id: actor.id,
      email: actor.email,
      name: actor.name,
      role: actor.role,
    },
  });
});
afterAll(async () => {
  await prisma.auditEvent.deleteMany({ where: { actorId: actor.id } });
  await prisma.matter.deleteMany({ where: { id: { in: matterIds } } });
  await prisma.user.delete({ where: { id: actor.id } });
});
async function file(stage = "under_contract") {
  const m = await prisma.matter.create({
    data: {
      title: "Synthetic to-do file",
      propertyAddress: "41 Synthetic Lane",
      side: "buyer",
      packageCode: "essentials",
      business: "weatherly",
      stage,
      deadlineTimeZone: "America/New_York",
      details: { fileReview: { status: "confirmed" } },
    },
  });
  matterIds.push(m.id);
  return m;
}
it("preserves existing bodies, completion dates, timestamps and revisions through the additive migration", async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const schema = "todo_" + randomUUID().replaceAll("-", "");
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(
      'CREATE TABLE "PrivateTodo" (LIKE public."PrivateTodo" INCLUDING ALL)',
    );
    await client.query(
      'ALTER TABLE "PrivateTodo" DROP COLUMN "dueDate",DROP COLUMN "pinned",DROP COLUMN "linkKind",DROP COLUMN "linkId",DROP COLUMN "linkSide"',
    );
    for (const completed of [false, true])
      await client.query(
        'INSERT INTO "PrivateTodo" (id,"ownerId",body,"completedAt",revision,"createdAt","updatedAt") VALUES ($1,$2,$3,$4,7,$5,$5)',
        [
          String(completed),
          "synthetic",
          "Exact original\nbody  ",
          completed ? "2026-12-01T15:00:00Z" : null,
          "2026-11-01T12:00:00Z",
        ],
      );
    const before = (
      await client.query('SELECT * FROM "PrivateTodo" ORDER BY id')
    ).rows;
    await client.query(
      readFileSync(
        "packages/db/prisma/migrations/20261208010000_unified_private_todos/migration.sql",
        "utf8",
      ),
    );
    const after = (
      await client.query('SELECT * FROM "PrivateTodo" ORDER BY id')
    ).rows;
    expect(
      after.map(({ dueDate, pinned, linkKind, linkId, linkSide, ...r }) => r),
    ).toEqual(before);
    expect(
      after.every(
        (r) =>
          r.dueDate === null &&
          r.pinned === false &&
          r.linkKind === null &&
          r.linkId === null &&
          r.linkSide === null,
      ),
    ).toBe(true);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
it("uses one record across file/open/all views; pins exclude items and survive Clear completed", async () => {
  const m = await file();
  let t = await addPrivateTodo(actor, {
    matterId: m.id,
    body: "Confirm walkthrough",
    dueDate: "2026-12-10",
  });
  expect(t).toMatchObject({
    pinned: false,
    completedAt: null,
    dueDate: "2026-12-10",
    link: null,
  });
  expect(
    (await listPrivateTodos(actor, { view: "open" })).items.some(
      (r) => r.id === t.id,
    ),
  ).toBe(true);
  t = await setPrivateTodoCompletion(actor, t.id, {
    expectedRevision: t.revision,
    completed: true,
  });
  expect(
    (await listPrivateTodos(actor, { view: "open" })).items.some(
      (r) => r.id === t.id,
    ),
  ).toBe(false);
  expect(
    (await listPrivateTodos(actor, { matterId: m.id, view: "file" })).items,
  ).toEqual([t]);
  t = await setPrivateTodoCompletion(actor, t.id, {
    expectedRevision: t.revision,
    pinned: true,
  });
  expect(await clearCompletedPrivateTodos(actor, { matterId: m.id })).toEqual({
    removed: 0,
  });
  await expect(
    setPrivateTodoCompletion(actor, t.id, {
      expectedRevision: t.revision,
      completed: false,
    }),
  ).rejects.toMatchObject({ status: 409 });
  t = await setPrivateTodoCompletion(actor, t.id, {
    expectedRevision: t.revision,
    pinned: false,
  });
  t = await setPrivateTodoCompletion(actor, t.id, {
    expectedRevision: t.revision,
    completed: false,
  });
  expect(
    (await listPrivateTodos(actor, { view: "open" })).items.some(
      (r) => r.id === t.id,
    ),
  ).toBe(true);
  await removePrivateTodo(actor, t.id, { expectedRevision: t.revision });
});
it("lists only active-file unchecked unpinned items, including more than one page, with no-date oldest first", async () => {
  const active = await file();
  await prisma.privateTodo.createMany({
    data: Array.from({ length: 105 }, (_, i) => ({
      ownerId: actor.id,
      matterId: active.id,
      body: "Synthetic " + i,
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, i)),
    })),
  });
  for (const stage of ["closed", "terminated", "archived", "pending_review"]) {
    const m = await file(stage);
    await prisma.privateTodo.create({
      data: { ownerId: actor.id, matterId: m.id, body: "Inactive" },
    });
  }
  await prisma.privateTodo.createMany({
    data: [
      { ownerId: actor.id, matterId: active.id, body: "Pinned", pinned: true },
      {
        ownerId: actor.id,
        matterId: active.id,
        body: "Done",
        completedAt: new Date(),
      },
      { ownerId: actor.id, body: "General" },
    ],
  });
  const open = await listPrivateTodos(actor, { view: "open" });
  expect(open.items.filter((r) => r.matterId === active.id)).toHaveLength(105);
  expect(open.items.map((r) => r.body)).not.toContain("Inactive");
  expect(open.items.map((r) => r.body)).not.toContain("Pinned");
  expect(open.items.map((r) => r.body)).not.toContain("General");
  expect(open.nextCursor).toBeNull();
  expect(
    open.items.filter((r) => r.matterId === active.id).map((r) => r.body),
  ).toEqual(Array.from({ length: 105 }, (_, i) => "Synthetic " + i));
});
it("validates links on the server, keeps labels current, and detaches deleted steps/documents without losing their to-dos", async () => {
  const m = await file(),
    other = await file(),
    task = await prisma.task.create({
      data: { matterId: m.id, title: "Final Walkthrough", visibility: "agent" },
    });
  let linked = await addPrivateTodo(actor, {
    matterId: m.id,
    body: "Call inspector",
    link: { kind: "checklist", id: task.id },
  });
  expect(linked.link?.label).toBe("Final Walkthrough");
  await expect(
    addPrivateTodo(actor, {
      matterId: other.id,
      body: "Cross-file",
      link: { kind: "checklist", id: task.id },
    }),
  ).rejects.toMatchObject({ code: "INVALID_TODO_LINK" });
  await expect(
    addPrivateTodo(actor, {
      matterId: m.id,
      body: "Wrong side",
      link: { kind: "compliance", id: "01.fake", side: "seller" },
    }),
  ).rejects.toMatchObject({ code: "INVALID_TODO_LINK" });
  await prisma.task.update({
    where: { id: task.id },
    data: { title: "Walkthrough renamed" },
  });
  expect(
    (await listPrivateTodos(actor, { matterId: m.id })).items.find(
      (r) => r.id === linked.id,
    )?.link?.label,
  ).toBe("Walkthrough renamed");
  await deleteTask(actor, m.id, task.id, { expectedRevision: task.revision });
  linked = (await listPrivateTodos(actor, { matterId: m.id })).items.find(
    (r) => r.id === linked.id,
  )!;
  expect(linked).toMatchObject({
    body: "Call inspector",
    completedAt: null,
    link: null,
  });
  expect(
    (await prisma.privateTodo.findUniqueOrThrow({ where: { id: linked.id } }))
      .linkId,
  ).toBeNull();
  let c = await getCompliance(actor, m.id);
  c = await updateCompliance(actor, m.id, {
    side: "buyer",
    expectedRevision: c.revision,
    operation: { type: "add", folderId: "05", name: "FHA Amendatory" },
  });
  const row = c.folders[4].items.find((r) => r.custom)!;
  const docTodo = await addPrivateTodo(actor, {
    matterId: m.id,
    body: "Obtain signature",
    link: { kind: "compliance", id: row.id, side: "buyer" },
  });
  expect(docTodo.link?.label).toBe("FHA Amendatory");
  await updateCompliance(actor, m.id, {
    side: "buyer",
    expectedRevision: c.revision,
    operation: { type: "remove", rowId: row.id },
  });
  expect(
    (await listPrivateTodos(actor, { matterId: m.id })).items.find(
      (r) => r.id === docTodo.id,
    ),
  ).toMatchObject({ body: "Obtain signature", link: null });
});
it("rejects agent/client access, another owner’s mutation and invalid dates", async () => {
  const m = await file(),
    t = await addPrivateTodo(actor, { matterId: m.id, body: "Private only" });
  for (const role of ["agent", "client"] as const) {
    await expect(
      listPrivateTodos({ ...actor, role }, { view: "open" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      addPrivateTodo({ ...actor, role }, { matterId: m.id, body: "No" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      setPrivateTodoCompletion({ ...actor, role }, t.id, {
        expectedRevision: 1,
        pinned: true,
      }),
    ).rejects.toMatchObject({ status: 403 });
  }
  await expect(
    setPrivateTodoCompletion({ ...actor, id: randomUUID() }, t.id, {
      expectedRevision: 1,
      completed: true,
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    addPrivateTodo(actor, {
      matterId: m.id,
      body: "Invalid",
      dueDate: "2026-02-30",
    }),
  ).rejects.toThrow();
});
it("groups calendar dates without DST shifts and colors today through three days ahead amber", () => {
  const now = new Date("2026-12-08T04:30:00Z"),
    matter = {
      propertyAddress: "Synthetic",
      deadlineTimeZone: "America/New_York",
    }; // still Monday Dec 7 locally
  for (const [date, group, urgency] of [
    ["2026-12-06", "Overdue", "overdue"],
    ["2026-12-07", "Due this week", "soon"],
    ["2026-12-10", "Due this week", "soon"],
    ["2026-12-11", "Due this week", ""],
    ["2026-12-13", "Due this week", ""],
    ["2026-12-14", "Later", ""],
  ] as const) {
    expect(todoGroup({ dueDate: date, matter }, now)).toBe(group);
    expect(todoUrgency({ dueDate: date, matter }, now)).toBe(urgency);
  }
  expect(todoGroup({ dueDate: null, matter }, now)).toBe("No date");
  expect(
    todoUrgency(
      { dueDate: "2026-03-09", matter },
      new Date("2026-03-08T07:00:00Z"),
    ),
  ).toBe("soon");
});

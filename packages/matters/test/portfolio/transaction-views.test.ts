import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  changeFileLifecycle,
  editActualClosingDate,
  previewCloseOut,
} from "../../src/commands/file-actions";
import { listPortfolioTransactions } from "../../src/portfolio/transactions";
import { createPortfolioRouter } from "../../src/portfolio/router";
import { listTransactionView } from "../../src/portfolio/transaction-views";

const key = "transaction-views-" + randomUUID();
const actor = (role: Principal["role"]): Principal => ({
  id: key + role,
  role,
  email: key + role + "@example.test",
  name: role,
  sessionId: key,
});
const owner = actor("coordinator");
const agent = actor("agent");
const stranger = { ...agent, id: key + "stranger" };
const effects = { async onTransition() {} };
const now = new Date("2026-12-20T16:00:00Z");

afterAll(async () => {
  await prisma.htoClosing.deleteMany({
    where: { manualPropertyAddress: { contains: key } },
  });
  await prisma.auditEvent.deleteMany({ where: { actorId: owner.id } });
  await prisma.matter.deleteMany({
    where: { propertyAddress: { contains: key } },
  });
  await prisma.rosterAgent.deleteMany({ where: { name: key } });
  await prisma.user.deleteMany({ where: { id: agent.id } });
});

it("shares closing and price changes, scopes agent rows, and keeps manual and archival history separate", async () => {
  const { sessionId: _, ...user } = agent;
  await prisma.user.create({ data: user });
  const roster = await prisma.rosterAgent.create({
    data: { name: key, business: "weatherly", userId: agent.id },
  });
  const file = (name: string, data = {}) =>
    prisma.matter.create({
      data: {
        title: name,
        propertyAddress: key + " " + name,
        side: "buyer",
        business: "weatherly",
        packageCode: "complete",
        checklistVersion: 1,
        agentId: agent.id,
        agentRosterId: roster.id,
        ...data,
      },
    });
  const closing = await file("Soon", {
    propertyAddress: key + " 190 Glenkirk Drive 101B, Blacklick, OH 43004",
  });
  const archived = await file("Terminated history", {
    stage: "archived",
    details: { termination: { at: "2026-12-16T00:00:00Z" } },
  });
  const historical = await file("Last year", {
    stage: "closed",
    actualClosingDate: "2025-12-08",
    purchasePriceCents: 18000000,
  });
  const later = await file("Later");
  const hidden = await file("Retired listing", { stage: "listing" });
  await prisma.matter.update({
    where: { id: closing.id },
    data: {
      purchasePriceCents: 25000000,
      details: { clients: [{ name: "Sample Client" }] },
    },
  });
  await prisma.task.createMany({
    data: [
      {
        matterId: closing.id,
        title: "Closing",
        kind: "checklist",
        stepKey: "closing",
        dueDate: "2027-01-08",
        status: "pending",
        details: { appointmentAt: "2027-01-06T15:00:00Z" },
      },
      {
        matterId: closing.id,
        title: "Earnest money",
        kind: "checklist",
        stepKey: "earnest_money",
        dueDate: "2026-12-18",
        status: "pending",
      },
      {
        matterId: later.id,
        title: "Inspection",
        kind: "checklist",
        stepKey: "inspections",
        dueDate: "2026-12-22",
        status: "pending",
      },
    ],
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.principal = req.headers["x-test-agent"] ? agent : owner;
    next();
  });
  app.use(
    createPortfolioRouter({
      async listEmailWork() {
        return [];
      },
    }),
  );
  app.use(
    (
      error: { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(error.status ?? 500).json({ message: String(error) }),
  );
  await request(app)
    .post("/weatherly-operations/rows")
    .send({
      address: { street: key + " Manual", city: "", state: "", zip: "" },
      agentRosterId: roster.id,
      clients: [],
      side: "seller",
      status: "closed",
      closeDate: "2026-12-10",
      contractClosingDate: null,
      listedDate: null,
      purchasePriceCents: 20000000,
      finalSalePriceCents: 20500000,
    })
    .expect(201);
  const view = () => listTransactionView(agent, {}, false, now);
  const before = await view();
  expect(before.rows.map(({ id }) => id)).toEqual(
    expect.arrayContaining([closing.id, later.id, archived.id]),
  );
  expect(before.rows.map(({ id }) => id)).toContain(historical.id);
  expect(before.rows.map(({ id }) => id)).not.toContain(hidden.id);
  expect(before.rows.find(({ id }) => id === archived.id)).toMatchObject({
    status: "terminated",
    archived: true,
  });
  expect(before.rows.find(({ id }) => id === closing.id)).toMatchObject({
    scheduled: true,
    contractCloseDate: "2027-01-08",
    clients: ["Sample Client"],
    contractPrice: 25000000,
  });
  expect(before.metrics).toMatchObject({
    active: 2,
    closingSoon: 1,
    closed: 0,
  });
  expect((await listTransactionView(stranger, {}, false, now)).rows).toEqual(
    [],
  );
  await request(app)
    .get("/weatherly-operations")
    .set("x-test-agent", "1")
    .expect(403);
  const daily = await listPortfolioTransactions(
    owner,
    { daily: "1", q: key },
    {
      async listEmailWork() {
        return [];
      },
    },
  );
  expect(daily.items.map(({ id }) => id)).toEqual([closing.id, later.id]);
  expect(daily.items[0].nextDeadline?.label).toBe("Earnest money");
  const preview = await previewCloseOut(owner, closing.id);
  expect(preview.contractPriceCents).toBe(25000000);
  const closed = await changeFileLifecycle(
    owner,
    closing.id,
    {
      action: "close_out",
      expectedRevision: preview.expectedRevision,
      actualClosingDate: "2026-12-20",
      finalSalePriceCents: 25750000,
    },
    effects,
  );
  expect((await view()).rows.find(({ id }) => id === closing.id)).toMatchObject(
    {
      status: "closed",
      actualCloseDate: "2026-12-20",
      finalPrice: 25750000,
      contractPrice: 25000000,
      scheduled: false,
    },
  );
  expect((await view()).metrics).toMatchObject({
    closed: 1,
    volume: "25750000",
  });
  const operations = await listTransactionView(
    owner,
    { agent: roster.id, productionRange: "this_month" },
    true,
    now,
  );
  expect(operations.metrics).toMatchObject({ closed: 2, volume: "46250000" });
  expect(operations.rows.some(({ manual }) => manual)).toBe(true);
  expect(
    operations.rows.find(({ id }) => id === closing.id)?.editorAddress,
  ).toEqual({
    street: key + " 190 Glenkirk Drive 101B",
    city: "Blacklick",
    state: "OH",
    zip: "43004",
  });
  expect((await view()).rows.every(({ manual }) => !manual)).toBe(true);
  const edit = await request(app)
    .patch("/weatherly-operations/files/" + closing.id)
    .send({ expectedRevision: closed.revision, finalSalePriceCents: 25500000 })
    .expect(200);
  const revised = await editActualClosingDate(owner, closing.id, {
    expectedRevision: edit.body.revision,
    actualClosingDate: "2026-12-19",
  });
  const search = await listTransactionView(
    agent,
    { q: "sample client", status: "closed", side: "buyer" },
    false,
    now,
  );
  expect(search.rows).toHaveLength(1);
  expect(search.rows[0]).toMatchObject({
    finalPrice: 25500000,
    actualCloseDate: "2026-12-19",
  });
  await changeFileLifecycle(
    owner,
    closing.id,
    { action: "reopen", expectedRevision: revised.revision },
    effects,
  );
  expect(
    await prisma.matter.findUnique({ where: { id: closing.id } }),
  ).toMatchObject({
    stage: "under_contract",
    actualClosingDate: null,
    finalSalePriceCents: null,
  });
  const lastYear = await listTransactionView(
    agent,
    { range: "last_year", status: "closed" },
    false,
    now,
  );
  expect(lastYear.rows).toEqual([
    expect.objectContaining({ id: historical.id, finalPrice: 18000000 }),
  ]);

  const filtered = await listTransactionView(
    agent,
    { range: "last_year", productionRange: "last_year", side: "seller" },
    false,
    now,
  );
  expect(filtered.rows).toEqual([]);
  expect(filtered.metrics).toMatchObject({
    active: 2,
    closingSoon: 1,
    closed: 1,
    volume: "18000000",
  });
  const datedHistory = await listTransactionView(
    agent,
    { range: "last_year" },
    false,
    now,
  );
  expect(datedHistory.rows.map(({ id }) => id)).toEqual([historical.id]);
  expect(datedHistory.metrics.closed).toBe(0);

  const paged = await listTransactionView(
    agent,
    { page: "2", side: "buyer" },
    false,
    now,
  );
  expect(paged.rows).toEqual([]);
  const exported = await listTransactionView(
    agent,
    { page: "2", side: "buyer", export: "1" },
    false,
    now,
  );
  expect(exported.rows.map(({ id }) => id)).toEqual(
    (await view()).rows.map(({ id }) => id),
  );
  expect(exported.rows).toHaveLength(exported.total);
  expect(
    (await listTransactionView(stranger, { export: "1" }, false, now)).rows,
  ).toEqual([]);
  const agentNameSearch = await listTransactionView(
    owner,
    { q: key, agent: roster.id, side: "seller" },
    true,
    now,
  );
  expect(agentNameSearch.rows).toEqual([
    expect.objectContaining({ side: "seller" }),
  ]);
});

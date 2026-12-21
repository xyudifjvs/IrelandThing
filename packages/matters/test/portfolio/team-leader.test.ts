import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { beforeAll, afterAll, expect, it } from "vitest";
import { updateRosterAgent } from "../../../onboarding/src/roster-write";
import { prisma } from "@weatherly/db";
import { HttpError, sanitizeError, type Principal } from "@weatherly/platform";
import { listAgentCalendar } from "../../src/portfolio/agent-calendar";
import { listTeamTransactions } from "../../src/hto-operations/queries";
import {
  addManualClosing,
  updateManualClosing,
} from "../../src/hto-operations/manual";
import {
  createHtoOperationsRouter,
  syncHtoClosing,
} from "../../src/hto-operations";
import { createPortfolioRouter } from "../../src/portfolio/router";
import {
  changeFileLifecycle,
  editActualClosingDate,
} from "../../src/commands/file-actions";
import { requireMatter } from "../../src/access";
import { registerProfileRoutes } from "../../../identity/src/profile-routes";

const prefix = `team-${randomUUID()}`;
const actor = (suffix: string, role: Principal["role"]): Principal => ({
  id: prefix + suffix,
  sessionId: prefix + suffix,
  email: prefix + suffix + "@example.test",
  name: suffix,
  role,
});
const owner = actor("owner", "coordinator"),
  leader = actor("leader", "agent"),
  agent = actor("agent", "agent"),
  client = actor("client", "client");
let rosterId: string;
const ids: string[] = [];
const rows: string[] = [];
const range = { from: "2026-12-01", through: "2027-01-11" };
const now = new Date("2026-12-09T15:00:00Z");
beforeAll(async () => {
  await prisma.user.createMany({
    data: [owner, leader, agent, client].map(({ id, email, name, role }) => ({
      id,
      email,
      name,
      role,
    })),
  });
  rosterId = (
    await prisma.rosterAgent.create({
      data: {
        name: "Team leader",
        business: "hto",
        userId: leader.id,
        teamLeaderView: true,
      },
    })
  ).id;
});
afterAll(async () => {
  await prisma.htoClosing.deleteMany({
    where: { OR: [{ id: { in: rows } }, { matterId: { in: ids } }] },
  });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: [owner.id, leader.id, agent.id, client.id] } },
  });
  await prisma.matter.deleteMany({ where: { id: { in: ids } } });
  await prisma.rosterAgent.deleteMany({ where: { id: rosterId } });
  await prisma.user.deleteMany({
    where: { id: { in: [owner.id, leader.id, agent.id, client.id] } },
  });
});
async function file(
  business: "hto" | "weatherly" = "hto",
  stage = "under_contract",
) {
  const m = await prisma.matter.create({
    data: {
      title: prefix,
      propertyAddress: `930 ${business} Lake Rd`,
      side: "buyer",
      business,
      agentId: agent.id,
      agentRosterId: rosterId,
      stage,
      checklistVersion: 1,
      packageCode: "essentials",
      purchasePriceCents: 50_000_000,
      tasks: {
        create: [
          {
            title: "Closing",
            stepKey: "closing",
            dueDate: "2026-12-15",
            dateCapable: true,
            visibility: "agent",
          },
          {
            title: "Inspection",
            stepKey: "inspection",
            dueDate: "2026-12-10",
            details: { scheduled: true, appointmentAt: "2026-12-10T15:00:00Z" },
            visibility: "agent",
          },
          {
            title: "Not needed",
            stepKey: "home_warranty",
            dueDate: "2026-12-10",
            status: "not_applicable",
            visibility: "agent",
          },
        ],
      },
    },
  });
  ids.push(m.id);
  await prisma.$transaction((tx) => syncHtoClosing(tx, owner, m.id));
  return m;
}
it("grants team reads only to a currently enabled, active HTO roster login; revocation is immediate", async () => {
  for (const p of [owner, agent, client]) {
    await expect(listTeamTransactions(p, {})).rejects.toMatchObject({
      status: 403,
    });
    await expect(listAgentCalendar(p, range, now, true)).rejects.toMatchObject({
      status: 403,
    });
  }
  await expect(
    updateRosterAgent(leader, rosterId, {
      expectedRevision: 1,
      teamLeaderView: true,
    }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(listTeamTransactions(leader, {})).resolves.toHaveProperty(
    "rows",
  );
  for (const patch of [
    { teamLeaderView: false },
    { teamLeaderView: true, business: "weatherly" as const },
    { business: "hto" as const, archivedAt: new Date() },
  ]) {
    await prisma.rosterAgent.update({ where: { id: rosterId }, data: patch });
    await expect(listTeamTransactions(leader, {})).rejects.toMatchObject({
      code: "TEAM_ACCESS_DENIED",
    });
  }
  await prisma.rosterAgent.update({
    where: { id: rosterId },
    data: { archivedAt: null, business: "hto", teamLeaderView: true },
  });
});
it("shows only active HTO calendar items, agent labels and filters, while own calendar stays scoped", async () => {
  const active = await file(),
    weatherly = await file("weatherly"),
    closed = await file("hto", "closed"),
    terminated = await file("hto", "terminated");
  const team = await listAgentCalendar(leader, range, now, true);
  expect(team.items.some((i) => i.matterId === active.id)).toBe(true);
  expect(
    team.items.some((i) =>
      [weatherly.id, closed.id, terminated.id].includes(i.matterId),
    ),
  ).toBe(false);
  expect(team.items.some((i) => i.label === "Not needed")).toBe(false);
  expect(
    team.items
      .filter((i) => i.matterId === active.id)
      .every((i) => "agentName" in i && i.agentName === "Team leader"),
  ).toBe(true);
  expect(
    (
      await listAgentCalendar(
        leader,
        { ...range, agentId: "nonexistent" },
        now,
        true,
      )
    ).items,
  ).toEqual([]);
  expect((await listAgentCalendar(leader, range, now)).items).toEqual([]);
  await expect(requireMatter(leader, active.id)).rejects.toMatchObject({
    status: 404,
  });
  const report = await listTeamTransactions(leader, { range: "all_time" }, now);
  expect(report.rows.some((r) => r.matterId === weatherly.id)).toBe(false);
  expect(
    report.rows.every((r) => r.match === null && !r.canonicalDateEditable),
  ).toBe(true);
});
it("uses the single actual close date for rows, totals and corrections, then restores active state on reopen", async () => {
  const m = await file();
  const filters = { range: "this_month", agentId: rosterId };
  let view = await listTeamTransactions(leader, filters, now);
  expect(view.rows.find((r) => r.matterId === m.id)).toMatchObject({
    status: "under_contract",
    checklistCloseDate: "2026-12-15",
    actualCloseDate: null,
  });
  const before = view.totals.closed;
  const effects = { onTransition: async () => {} };
  await expect(
    changeFileLifecycle(
      leader,
      m.id,
      {
        action: "close_out",
        expectedRevision: 1,
        actualClosingDate: "2026-12-14",
      },
      effects,
    ),
  ).rejects.toMatchObject({ status: 403 });
  const closed = await changeFileLifecycle(
    owner,
    m.id,
    {
      action: "close_out",
      expectedRevision: 1,
      actualClosingDate: "2026-12-14",
    },
    effects,
  );
  view = await listTeamTransactions(leader, filters, now);
  expect(view.rows.find((r) => r.matterId === m.id)).toMatchObject({
    status: "closed",
    actualCloseDate: "2026-12-14",
    checklistCloseDate: "2026-12-15",
  });
  expect(view.totals.closed).toBe(before + 1);
  const corrected = await editActualClosingDate(owner, m.id, {
    expectedRevision: closed.revision,
    actualClosingDate: "2026-11-30",
  });
  expect(
    (await prisma.matter.findUniqueOrThrow({ where: { id: m.id } })).stage,
  ).toBe("closed");
  expect(
    (await listTeamTransactions(leader, filters, now)).rows.some(
      (r) => r.matterId === m.id,
    ),
  ).toBe(false);
  await expect(
    editActualClosingDate(leader, m.id, {
      expectedRevision: corrected.revision,
      actualClosingDate: "2026-12-01",
    }),
  ).rejects.toMatchObject({ status: 403 });
  await changeFileLifecycle(
    owner,
    m.id,
    { action: "reopen", expectedRevision: corrected.revision },
    effects,
  );
  expect(
    (await listTeamTransactions(leader, filters, now)).rows.find(
      (r) => r.matterId === m.id,
    ),
  ).toMatchObject({ status: "under_contract", actualCloseDate: null });
});
it("reflects coordinator manual rows immediately, ignores contract dates in closed totals and allows coordinator-only changes", async () => {
  const input = {
    address: { street: prefix, city: "Test", state: "OH", zip: "00000" },
    agentRosterId: rosterId,
    clients: [],
    side: "seller",
    status: "under_contract",
    contractClosingDate: "2026-12-15",
    closeDate: null,
    listedDate: null,
    purchasePriceCents: 10_000,
  };
  const row = await addManualClosing(owner, input);
  rows.push(row.id);
  expect(
    (await listTeamTransactions(leader, { range: "all_time" })).rows.find(
      (r) => r.id === row.id,
    ),
  ).toMatchObject({
    checklistCloseDate: "2026-12-15",
    actualCloseDate: null,
    status: "under_contract",
  });
  await expect(
    updateManualClosing(leader, row.id, {
      ...input,
      expectedRevision: row.revision,
    }),
  ).rejects.toMatchObject({ status: 403 });
  await updateManualClosing(owner, row.id, {
    ...input,
    closeDate: "2026-12-14",
    expectedRevision: row.revision,
  });
  expect(
    (await listTeamTransactions(leader, { range: "all_time" })).rows.find(
      (r) => r.id === row.id,
    ),
  ).toMatchObject({ actualCloseDate: "2026-12-14", status: "closed" });
  await prisma.htoClosing.delete({ where: { id: row.id } });
  expect(
    (await listTeamTransactions(leader, { range: "all_time" })).rows.some(
      (r) => r.id === row.id,
    ),
  ).toBe(false);
});
it("rejects team write routes, admin reads/mutations and permission self-escalation through HTTP", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as typeof req & { principal: Principal }).principal = leader;
    next();
  });
  const router = express.Router();
  registerProfileRoutes(router);
  app.use("/api/v1", router);
  app.use("/api/v1/portfolio", createPortfolioRouter({} as never));
  app.use(
    "/api/v1/hto-operations",
    createHtoOperationsRouter({
      updateFileFacts: async () => {
        throw Error("Must never write");
      },
    }),
  );
  app.use(
    (e: unknown, _req: unknown, res: express.Response, _next: unknown) => {
      res
        .status(
          e instanceof HttpError
            ? e.status
            : e instanceof Error && e.name === "ZodError"
              ? 422
              : 500,
        )
        .json(sanitizeError(e));
    },
  );
  await request(app)
    .get("/api/v1/portfolio/team-transactions?range=all_time")
    .expect(404);
  await request(app).get("/api/v1/portfolio/team-calendar").expect(404);
  for (const method of ["post", "patch", "delete"] as const)
    await request(app)
      [method]("/api/v1/portfolio/team-transactions")
      .send({})
      .expect(404);
  await request(app).get("/api/v1/hto-operations").expect(403);
  await request(app).post("/api/v1/hto-operations/rows").send({}).expect(403);
  await request(app)
    .patch("/api/v1/profile")
    .send({ teamLeaderView: true })
    .expect(422);
});

it("never interprets an old open-tab expected-date payload as an actual closing", async () => {
  const row = await addManualClosing(owner, {
    address: {
      street: prefix + " legacy",
      city: "Test",
      state: "OH",
      zip: "00000",
    },
    agentRosterId: rosterId,
    clients: [],
    side: "seller",
    status: "under_contract",
    closeDate: "2026-12-20",
    listedDate: null,
    purchasePriceCents: null,
  });
  rows.push(row.id);
  expect(
    (await listTeamTransactions(leader, { range: "all_time" })).rows.find(
      (r) => r.id === row.id,
    ),
  ).toMatchObject({
    status: "under_contract",
    checklistCloseDate: "2026-12-20",
    actualCloseDate: null,
  });
});

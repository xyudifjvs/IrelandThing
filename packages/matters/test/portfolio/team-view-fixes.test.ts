import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  listHtoOperations,
  listTeamTransactions,
} from "../../src/hto-operations/queries";
import { listAgentCalendar } from "../../src/portfolio/agent-calendar";
import { listPortfolioCalendar } from "../../src/portfolio/calendar";
import {
  htoAgentFilter,
  htoLinkedAgent,
} from "../../src/hto-operations/agent-link";
import { closingDateText } from "../../../../apps/web/app/(workspace)/workspace/_features/hto-operations/model";
const prefix = `team-view-${randomUUID()}`;
const principal = (name: string, role: Principal["role"]): Principal => ({
  id: prefix + name,
  name,
  role,
  email: prefix + name + "@example.test",
  sessionId: prefix + name,
});
const owner = principal("owner", "coordinator"),
  leader = principal("leader", "agent"),
  agent = principal("Preview Agent", "agent");
const rosterId = prefix + "roster",
  leaderRosterId = prefix + "leader-roster",
  matterId = prefix + "file",
  closingId = prefix + "closing";
const range = { from: "2026-12-01", through: "2027-01-11" },
  now = new Date("2026-12-09T15:00:00Z");
beforeAll(async () => {
  await prisma.user.createMany({
    data: [owner, leader, agent].map(({ id, name, role, email }) => ({
      id,
      name,
      role,
      email,
    })),
  });
  await prisma.rosterAgent.createMany({
    data: [
      {
        id: rosterId,
        name: "Preview Agent",
        userId: agent.id,
        business: "hto",
      },
      {
        id: leaderRosterId,
        name: "Leader",
        userId: leader.id,
        business: "hto",
        teamLeaderView: true,
      },
    ],
  });
  await prisma.matter.create({
    data: {
      id: matterId,
      title: "103 Preswicke Ml",
      propertyAddress: "103 Preswicke Ml, Blacklick, OH 43004",
      business: "hto",
      side: "seller",
      stage: "under_contract",
      packageCode: "essentials",
      agentId: agent.id,
      agentRosterId: null,
      checklistVersion: 1,
      deadlineTimeZone: "America/New_York",
      purchasePriceCents: 10000000,
      tasks: {
        create: [
          {
            id: closingId,
            title: "Closing",
            stepKey: "closing",
            dateCapable: true,
            dueDate: null,
            visibility: "client",
            details: { dateWording: "on or before 12/30" },
          },
          {
            title: "Home inspections",
            stepKey: "inspections",
            dateCapable: true,
            dueDate: "2026-12-10",
            visibility: "client",
          },
        ],
      },
      htoClosing: { create: {} },
    },
  });
});
afterAll(async () => {
  await prisma.htoClosing.deleteMany({ where: { matterId } });
  await prisma.matter.deleteMany({ where: { id: matterId } });
  await prisma.rosterAgent.deleteMany({
    where: { id: { in: [rosterId, leaderRosterId] } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: [owner.id, leader.id, agent.id] } },
  });
});
it("resolves existing account-only files to the real roster ID for filters, tiles, edit panels and team reads", async () => {
  for (const read of [
    () =>
      listHtoOperations(owner, { agentId: rosterId, range: "all_time" }, now),
    () =>
      listTeamTransactions(
        leader,
        { agentId: rosterId, range: "all_time" },
        now,
      ),
  ]) {
    const view = await read();
    expect(view.rows.find((r) => r.matterId === matterId)).toMatchObject({
      agentRosterId: rosterId,
      agentName: "Preview Agent",
      checklistCloseDateText: "on or before 12/30",
      checklistCloseDate: null,
    });
    expect(view.totals.underContract).toBe(1);
    expect(view.agents.some((a) => a.id === rosterId)).toBe(true);
  }
  expect(
    (
      await listHtoOperations(
        owner,
        { agentId: leaderRosterId, range: "all_time" },
        now,
      )
    ).rows.some((r) => r.matterId === matterId),
  ).toBe(false);
});
it("filters Team calendar using that same link and retains the full roster name in the API", async () => {
  const view = await listAgentCalendar(
    leader,
    { ...range, agentId: rosterId },
    now,
    true,
  );
  expect(view.items.some((r) => r.matterId === matterId)).toBe(true);
  expect(
    view.items
      .filter((r) => r.matterId === matterId)
      .every(
        (r) =>
          "agentRosterId" in r &&
          r.agentRosterId === rosterId &&
          r.agentName === "Preview Agent",
      ),
  ).toBe(true);
  expect(
    (
      await listAgentCalendar(
        leader,
        { ...range, agentId: leaderRosterId },
        now,
        true,
      )
    ).items.some((r) => r.matterId === matterId),
  ).toBe(false);
});
it("reads live display wording without changing the Closing task, file assignment, or coordinator Calendar", async () => {
  const before = await prisma.matter.findUniqueOrThrow({
      where: { id: matterId },
      include: { tasks: { orderBy: { id: "asc" } } },
    }),
    calendar = await listPortfolioCalendar(owner, range);
  await listHtoOperations(owner, {}, now);
  await listTeamTransactions(leader, {}, now);
  await listAgentCalendar(leader, range, now, true);
  expect(
    await prisma.matter.findUniqueOrThrow({
      where: { id: matterId },
      include: { tasks: { orderBy: { id: "asc" } } },
    }),
  ).toEqual(before);
  expect(await listPortfolioCalendar(owner, range)).toEqual(calendar);
  const wording = "On or before 12/29 — as agreed";
  await prisma.task.update({
    where: { id: closingId },
    data: { details: { dateWording: wording } },
  });
  const row = (await listTeamTransactions(leader, {}, now)).rows.find(
    (r) => r.matterId === matterId,
  )!;
  expect(closingDateText(row)).toBe(wording);
  await prisma.task.update({
    where: { id: closingId },
    data: { details: { dateWording: "on or before 12/30" } },
  });
});
it("uses actual closeout dates for the display, filtered totals and By agent, preserving planned wording", async () => {
  await prisma.matter.update({
    where: { id: matterId },
    data: { stage: "closed", actualClosingDate: "2026-12-28" },
  });
  try {
    const view = await listHtoOperations(
        owner,
        { agentId: rosterId, range: "this_month" },
        now,
      ),
      row = view.rows.find((r) => r.matterId === matterId)!;
    expect(closingDateText(row)).toBe("12/28/26");
    expect(row.checklistCloseDateText).toBe("on or before 12/30");
    expect(view.totals.closed).toBe(1);
    expect(view.byAgent.find((a) => a.id === rosterId)).toMatchObject({
      closed: 1,
      closedVolumeCents: "10000000",
    });
  } finally {
    await prisma.matter.update({
      where: { id: matterId },
      data: { stage: "under_contract", actualClosingDate: null },
    });
  }
});
it("keeps explicit roster assignments authoritative instead of guessing or reassigning accounts", async () => {
  await prisma.matter.update({
    where: { id: matterId },
    data: { agentRosterId: leaderRosterId },
  });
  try {
    expect(
      (await listHtoOperations(owner, { agentId: rosterId }, now)).rows.some(
        (r) => r.matterId === matterId,
      ),
    ).toBe(false);
    expect(
      (
        await listAgentCalendar(
          leader,
          { ...range, agentId: rosterId },
          now,
          true,
        )
      ).items.some((r) => r.matterId === matterId),
    ).toBe(false);
    const row = (
      await listHtoOperations(owner, { agentId: leaderRosterId }, now)
    ).rows.find((r) => r.matterId === matterId)!;
    expect(row.agentName).toBe("Leader");
  } finally {
    await prisma.matter.update({
      where: { id: matterId },
      data: { agentRosterId: null },
    });
  }
});
it("does not invent roster links for an unassigned account or match agent names", () => {
  expect(
    htoLinkedAgent({ rosterAgent: null, agent: { rosterAgent: null } }),
  ).toBeNull();
  expect(htoAgentFilter(rosterId)).toEqual({
    OR: [
      { agentRosterId: rosterId },
      { agentRosterId: null, agent: { rosterAgent: { id: rosterId } } },
    ],
  });
});
it("applies close-date display priority without treating display wording as a real date", () => {
  const row = {
    status: "under_contract" as const,
    actualCloseDate: null,
    checklistCloseDate: null,
    checklistCloseDateText: "on or before 12/30",
  };
  expect(closingDateText(row)).toBe("on or before 12/30");
  expect(closingDateText({ ...row, checklistCloseDate: "2026-12-31" })).toBe(
    "on or before 12/30",
  );
  expect(
    closingDateText({
      ...row,
      checklistCloseDateText: "",
      checklistCloseDate: "2026-12-31",
    }),
  ).toBe("On or before 12/31/26");
  expect(closingDateText({ ...row, checklistCloseDateText: "  " })).toBe("—");
  expect(
    closingDateText({
      ...row,
      status: "closed",
      actualCloseDate: "2026-12-29",
    }),
  ).toBe("12/29/26");
  expect(closingDateText({ ...row, status: "closed" })).toBe("—");
});

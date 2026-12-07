import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { prisma, Prisma } from "@weatherly/db";
import { type Principal, HttpError } from "@weatherly/platform";
import { getCompliance, updateCompliance } from "../src/compliance/service";
import { registerComplianceRoutes } from "../src/compliance/router";
import {
  complianceCounts,
  signatureGroups,
  reviewSubmissions,
  type ComplianceOperation,
  type ComplianceSnapshot,
} from "../src/compliance/model";
const prefix = `compliance-${randomUUID()}`;
const coordinator: Principal = {
  id: prefix,
  email: `${prefix}@example.test`,
  name: "Synthetic Compliance coordinator",
  role: "coordinator",
  sessionId: prefix,
};
const agent: Principal = {
  ...coordinator,
  id: prefix + "agent",
  email: `${prefix}-agent@example.test`,
  role: "agent",
};
const client: Principal = {
  ...coordinator,
  id: prefix + "client",
  email: `${prefix}-client@example.test`,
  role: "client",
};
const files: string[] = [];
beforeAll(async () => {
  for (const { id, email, name, role } of [coordinator, agent, client])
    await prisma.user.create({ data: { id, email, name, role } });
});
afterAll(async () => {
  await prisma.auditEvent.deleteMany({ where: { actorId: coordinator.id } });
  await prisma.matter.deleteMany({ where: { id: { in: files } } });
  await prisma.user.deleteMany({
    where: { id: { in: [coordinator.id, agent.id, client.id] } },
  });
});
async function file(data: Partial<Prisma.MatterUncheckedCreateInput> = {}) {
  const created = await prisma.matter.create({
    data: {
      title: "Synthetic Compliance file",
      propertyAddress: "121 Sample Lane",
      side: "buyer",
      business: "weatherly",
      packageCode: "essentials",
      agentId: agent.id,
      deadlineTimeZone: "America/New_York",
      details: { fileReview: { status: "confirmed" }, sentinel: "unchanged" },
      ...data,
    },
  });
  files.push(created.id);
  return created;
}
async function change(
  snapshot: ComplianceSnapshot,
  operation: ComplianceOperation,
  now = new Date("2026-12-03T02:00:00Z"),
) {
  return updateCompliance(
    coordinator,
    snapshot.matterId,
    { side: snapshot.side, expectedRevision: snapshot.revision, operation },
    now,
  );
}
for (const side of ["buyer", "seller"] as const)
  for (const business of ["hto", "weatherly"] as const)
    for (const compliance of [false, true])
      it(`opens a blank persistent ${side}/${business}/${compliance ? "compliance" : "coordination"} checklist without backfilling or gating it`, async () => {
        const created = await file({
          side,
          business,
          packageCode:
            business === "hto"
              ? "hto_included"
              : compliance
                ? "complete"
                : "essentials",
        });
        let snapshot = await getCompliance(coordinator, created.id);
        expect(snapshot).toMatchObject({
          side,
          editable: true,
          revision: 0,
          preferences: {
            openFolders: ["01"],
            hideCompleted: false,
            hideNotNeeded: false,
          },
        });
        expect(snapshot.folders.map((f) => f.id)).toEqual([
          "01",
          "02",
          "03",
          "04",
          "05",
          "06",
          "07",
          "08",
        ]);
        expect(snapshot.folders[4].items).toHaveLength(0);
        expect(
          snapshot.folders
            .flatMap((f) => f.items)
            .every(
              (r) =>
                r.status === "not_started" &&
                !r.completedOn &&
                !r.note &&
                !r.signers.length,
            ),
        ).toBe(true);
        expect(
          complianceCounts(
            snapshot.folders
              .filter((f) => f.id !== "08")
              .flatMap((f) => f.items),
          ).total,
        ).toBe(side === "buyer" ? 42 : 49);
        expect(
          await prisma.matterCompliance.count({
            where: { matterId: created.id },
          }),
        ).toBe(0);
        const row = snapshot.folders[0].items[0];
        snapshot = await change(snapshot, {
          type: "row",
          rowId: row.id,
          patch: { note: "Saved independently" },
        });
        expect(
          (await getCompliance(coordinator, created.id)).folders[0].items[0]
            .note,
        ).toBe("Saved independently");
        expect(snapshot.revision).toBe(1);
        expect(
          await prisma.matter.findUniqueOrThrow({ where: { id: created.id } }),
        ).toEqual(created);
        expect(
          await prisma.task.count({ where: { matterId: created.id } }),
        ).toBe(0);
        expect(
          await prisma.outboxJob.count({
            where: { payload: { path: ["matterId"], equals: created.id } },
          }),
        ).toBe(0);
      });
it("sets server-owned completion dates in the file timezone, preserves them on note edits, and clears them on uncheck", async () => {
  const created = await file();
  let snapshot = await getCompliance(coordinator, created.id);
  const id = snapshot.folders[0].items[0].id;
  snapshot = await change(snapshot, {
    type: "row",
    rowId: id,
    patch: { status: "done" },
  });
  expect(snapshot.folders[0].items[0]).toMatchObject({
    status: "done",
    completedOn: "2026-12-02",
  });
  snapshot = await change(
    snapshot,
    { type: "row", rowId: id, patch: { note: "Still Dec 2", status: "done" } },
    new Date("2026-12-05T17:00:00Z"),
  );
  expect(snapshot.folders[0].items[0].completedOn).toBe("2026-12-02");
  snapshot = await change(snapshot, {
    type: "row",
    rowId: id,
    patch: { status: "not_started" },
  });
  expect(snapshot.folders[0].items[0]).toMatchObject({
    status: "not_started",
    completedOn: null,
    note: "Still Dec 2",
  });
  await expect(
    change(snapshot, {
      type: "row",
      rowId: id,
      patch: { completedOn: "2000-01-01" } as never,
    }),
  ).rejects.toThrow();
});
it("groups one waiting document under every signer, excludes Not needed and termination from overall counts, and summarizes both closing submissions", async () => {
  const created = await file();
  let snapshot = await getCompliance(coordinator, created.id);
  const waiting = snapshot.folders[1].items.find(
    (r) => r.name === "HTO Team Disclosure (FE)",
  )!;
  snapshot = await change(snapshot, {
    type: "row",
    rowId: waiting.id,
    patch: {
      status: "waiting",
      signers: ["Listing Agent", "Seller"],
      otherSigner: "HOA",
    },
  });
  const groups = signatureGroups(snapshot.folders);
  expect(groups.map((g) => g.person)).toEqual([
    "Listing Agent",
    "Seller",
    "HOA",
  ]);
  expect(
    groups.every((g) => g.items.length === 1 && g.items[0].folderId === "02"),
  ).toBe(true);
  const notNeeded = snapshot.folders[0].items[0];
  snapshot = await change(snapshot, {
    type: "row",
    rowId: notNeeded.id,
    patch: { status: "not_needed" },
  });
  const termination = snapshot.folders[7].items[0];
  snapshot = await change(snapshot, {
    type: "row",
    rowId: termination.id,
    patch: { status: "done" },
  });
  expect(
    complianceCounts(
      snapshot.folders.filter((f) => f.id !== "08").flatMap((f) => f.items),
    ),
  ).toEqual({ total: 41, done: 0, waiting: 1, waitingAgent: 0 });
  const closing = snapshot.folders[6].items.filter((r) => r.review);
  expect(closing).toHaveLength(2);
  snapshot = await change(snapshot, {
    type: "row",
    rowId: closing[0].id,
    patch: { status: "submitted" },
  });
  expect(
    reviewSubmissions(snapshot.folders).filter((r) => r.folderId === "07"),
  ).toHaveLength(1);
  expect(
    reviewSubmissions(snapshot.folders).find((r) => r.folderId === "07")!.row
      .status,
  ).toBe("not_started");
  snapshot = await change(snapshot, {
    type: "row",
    rowId: closing[1].id,
    patch: { status: "submitted" },
  });
  expect(
    reviewSubmissions(snapshot.folders).find((r) => r.folderId === "07")!.row
      .completedOn,
  ).toBe("2026-12-02");
});
it("preserves exact added names/order, gives custom items all row controls, and permits removing only custom rows", async () => {
  const created = await file();
  let snapshot = await getCompliance(coordinator, created.id);
  for (const name of [
    "FHA Amendatory Clause",
    "Addendum 1 – Closing date extension",
  ])
    snapshot = await change(snapshot, { type: "add", folderId: "05", name });
  expect(snapshot.folders[4].items.map((r) => r.name)).toEqual([
    "FHA Amendatory Clause",
    "Addendum 1 – Closing date extension",
  ]);
  expect(snapshot.preferences.openFolders).toContain("05");
  const id = snapshot.folders[4].items[0].id;
  snapshot = await change(snapshot, {
    type: "row",
    rowId: id,
    patch: {
      status: "waiting",
      signers: ["Buyer"],
      note: "Plain <text> & notes",
      otherSigner: "Co-buyer Mike",
    },
  });
  expect(snapshot.folders[4].items[0]).toMatchObject({
    custom: true,
    review: false,
    note: "Plain <text> & notes",
    otherSigner: "Co-buyer Mike",
  });
  await expect(
    change(snapshot, {
      type: "remove",
      rowId: snapshot.folders[0].items[0].id,
    }),
  ).rejects.toMatchObject({ code: "STANDARD_COMPLIANCE_ROW" });
  snapshot = await change(snapshot, { type: "remove", rowId: id });
  expect(snapshot.folders[4].items.map((r) => r.name)).toEqual([
    "Addendum 1 – Closing date extension",
  ]);
  await expect(
    change(snapshot, { type: "add", folderId: "05", name: "  " }),
  ).rejects.toThrow();
});
it("retains folder/filter preferences and rejects stale simultaneous writes without losing saved notes", async () => {
  const created = await file();
  const initial = await getCompliance(coordinator, created.id);
  const saved = await change(initial, {
    type: "preferences",
    patch: {
      openFolders: ["02", "05"],
      hideCompleted: true,
      hideNotNeeded: true,
    },
  });
  expect((await getCompliance(coordinator, created.id)).preferences).toEqual({
    openFolders: ["02", "05"],
    hideCompleted: true,
    hideNotNeeded: true,
  });
  await expect(
    change(initial, {
      type: "row",
      rowId: initial.folders[0].items[0].id,
      patch: { note: "Stale" },
    }),
  ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  const writes = await Promise.allSettled(
    ["One", "Two"].map((note) =>
      change(saved, {
        type: "row",
        rowId: saved.folders[0].items[0].id,
        patch: { note },
      }),
    ),
  );
  expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const latest = await getCompliance(coordinator, created.id);
  expect(["One", "Two"]).toContain(latest.folders[0].items[0].note);
  expect(latest.preferences.openFolders).toEqual(["02", "05"]);
});
it("keeps buyer and seller progress separate if the transaction side is corrected", async () => {
  const created = await file();
  const buyer = await getCompliance(coordinator, created.id);
  await change(buyer, {
    type: "row",
    rowId: buyer.folders[0].items[0].id,
    patch: { status: "done", note: "Buyer evidence" },
  });
  await prisma.matter.update({
    where: { id: created.id },
    data: { side: "seller" },
  });
  await expect(
    change(buyer, {
      type: "row",
      rowId: buyer.folders[0].items[0].id,
      patch: { note: "Wrong side" },
    }),
  ).rejects.toMatchObject({ code: "COMPLIANCE_SIDE_CHANGED" });
  let seller = await getCompliance(coordinator, created.id);
  expect(seller.side).toBe("seller");
  expect(
    seller.folders
      .flatMap((f) => f.items)
      .every((r) => r.status === "not_started"),
  ).toBe(true);
  seller = await change(seller, {
    type: "row",
    rowId: seller.folders[0].items[0].id,
    patch: { note: "Seller evidence" },
  });
  await prisma.matter.update({
    where: { id: created.id },
    data: { side: "buyer" },
  });
  expect(
    (await getCompliance(coordinator, created.id)).folders[0].items[0],
  ).toMatchObject({ status: "done", note: "Buyer evidence" });
});
for (const stage of ["closed", "terminated"])
  it(`allows coordinator Compliance edits on ${stage} files without changing lifecycle or the Checklist`, async () => {
    const created = await file({ stage });
    let snapshot = await getCompliance(coordinator, created.id);
    expect(snapshot.editable).toBe(true);
    snapshot = await change(snapshot, {
      type: "row",
      rowId: snapshot.folders[0].items[0].id,
      patch: { status: "done", note: "After lifecycle transition" },
    });
    expect(snapshot.folders[0].items[0].status).toBe("done");
    expect(
      await prisma.matter.findUniqueOrThrow({ where: { id: created.id } }),
    ).toEqual(created);
  });
it("prevents archived data writes while allowing view preferences and cascades state when a file is removed", async () => {
  const created = await file({ stage: "archived" });
  let snapshot = await getCompliance(coordinator, created.id);
  expect(snapshot.editable).toBe(false);
  await expect(
    change(snapshot, {
      type: "row",
      rowId: snapshot.folders[0].items[0].id,
      patch: { note: "Forbidden" },
    }),
  ).rejects.toMatchObject({ code: "COMPLIANCE_READ_ONLY" });
  snapshot = await change(snapshot, {
    type: "preferences",
    patch: { openFolders: ["07"] },
  });
  expect(snapshot.preferences.openFolders).toEqual(["07"]);
  await prisma.matter.delete({ where: { id: created.id } });
  expect(
    await prisma.matterCompliance.count({ where: { matterId: created.id } }),
  ).toBe(0);
});
it("protects the coordinator-only API and returns private, noncacheable state", async () => {
  const created = await file();
  let actor = coordinator;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.principal = actor;
    next();
  });
  const router = express.Router();
  registerComplianceRoutes(router);
  app.use(router);
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) =>
      res.status(error instanceof HttpError ? error.status : 500).json({
        error: { code: error instanceof HttpError ? error.code : "INTERNAL" },
      }),
  );
  expect(
    (await request(app).get(`/${created.id}/compliance`)).headers[
      "cache-control"
    ],
  ).toBe("private, no-store");
  for (const forbidden of [agent, client]) {
    actor = forbidden;
    expect((await request(app).get(`/${created.id}/compliance`)).status).toBe(
      403,
    );
    expect(
      (await request(app).patch(`/${created.id}/compliance`).send({})).status,
    ).toBe(403);
  }
  actor = coordinator;
  await prisma.matter.update({
    where: { id: created.id },
    data: {
      stage: "pending_review",
      details: { fileReview: { status: "pending" } },
    },
  });
  await expect(
    updateCompliance(coordinator, created.id, {
      expectedRevision: 0,
      side: "buyer",
      operation: { type: "add", folderId: "05", name: "Pending" },
    }),
  ).rejects.toMatchObject({ code: "COMPLIANCE_READ_ONLY" });
});

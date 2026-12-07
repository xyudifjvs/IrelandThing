import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  complianceFolders,
  complianceCounts,
  complianceStatusText,
  reviewSubmissions,
  complianceEmailStepKey,
} from "../src/compliance/model";
import {
  getCompliance,
  updateCompliance,
  finishComplianceEmail,
  validateComplianceEmailContext,
} from "../src/compliance/service";
const actor: Principal = {
  id: "ready-" + randomUUID(),
  name: "Synthetic",
  email: "ready@example.test",
  role: "coordinator",
  sessionId: "synthetic",
};
const ids: string[] = [];
afterAll(async () => {
  await prisma.auditEvent.deleteMany({ where: { actorId: actor.id } });
  await prisma.emailDraft.deleteMany({ where: { matterId: { in: ids } } });
  await prisma.matter.deleteMany({ where: { id: { in: ids } } });
});
it("pairs a blank email row immediately before every review row on both sides, including both closing submissions", () => {
  for (const side of ["buyer", "seller"] as const) {
    const folders = complianceFolders(side);
    for (const folder of folders)
      for (const [i, row] of folder.items.entries())
        if (row.review) {
          const email = folder.items[i - 1];
          expect(email).toMatchObject({
            emailReviewId: row.id,
            name: "Email agent: file is ready to submit",
            status: "not_started",
            completedOn: null,
          });
        }
    expect(folders[6].items.filter((r) => r.emailReviewId)).toHaveLength(2);
  }
});
it("preserves historical review dates and maps them to Submitted without changing the saved state", () => {
  const state = {
    rows: {
      "07.submit-for-review": {
        status: "done" as const,
        completedOn: "2026-12-02",
        signers: [],
        otherSigner: "",
        note: "Original",
      },
    },
    customItems: [],
  };
  const folders = complianceFolders("buyer", state),
    row = folders[6].items.find((r) => r.id === "07.submit-for-review")!;
  expect(row.status).toBe("submitted");
  expect(complianceStatusText(row)).toBe("Submitted · Dec 2");
  expect(state.rows["07.submit-for-review"].status).toBe("done");
  expect(folders[6].items.find((r) => r.emailReviewId === row.id)?.status).toBe(
    "not_started",
  );
});
for (const business of ["hto", "weatherly"] as const)
  it(`handles manual readiness and submission statuses on ${business} without advancing the other closing row`, async () => {
    const matter = await prisma.matter.create({
      data: {
        title: "Synthetic readiness",
        propertyAddress: "1 Synthetic Lane",
        side: "buyer",
        business,
        packageCode: business === "hto" ? "hto_included" : "essentials",
        stage: "under_contract",
        details: { fileReview: { status: "confirmed" } },
      },
    });
    ids.push(matter.id);
    let snap = await getCompliance(actor, matter.id);
    const ready = snap.folders[6].items.filter((r) => r.emailReviewId),
      reviews = snap.folders[6].items.filter((r) => r.review);
    for (const status of ["waiting", "submitted"] as const)
      await expect(
        updateCompliance(actor, matter.id, {
          side: "buyer",
          expectedRevision: snap.revision,
          operation: { type: "row", rowId: ready[0].id, patch: { status } },
        }),
      ).rejects.toMatchObject({ code: "INVALID_COMPLIANCE_STATUS" });
    snap = await updateCompliance(
      actor,
      matter.id,
      {
        side: "buyer",
        expectedRevision: snap.revision,
        operation: {
          type: "row",
          rowId: ready[0].id,
          patch: { status: "done" },
        },
      },
      new Date("2026-12-08T15:00:00Z"),
    );
    expect(
      snap.folders[6].items.find((r) => r.id === reviews[0].id)?.status,
    ).toBe("waiting_agent");
    expect(
      snap.folders[6].items.find((r) => r.id === reviews[1].id)?.status,
    ).toBe("not_started");
    expect(complianceCounts(snap.folders[6].items).waitingAgent).toBe(1);
    expect(
      reviewSubmissions(snap.folders).find((r) => r.folderId === "07")?.row
        .status,
    ).toBe("waiting_agent");
    await expect(
      updateCompliance(actor, matter.id, {
        side: "buyer",
        expectedRevision: snap.revision,
        operation: {
          type: "row",
          rowId: reviews[0].id,
          patch: { status: "waiting" },
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_COMPLIANCE_STATUS" });
    snap = await updateCompliance(
      actor,
      matter.id,
      {
        side: "buyer",
        expectedRevision: snap.revision,
        operation: {
          type: "row",
          rowId: reviews[0].id,
          patch: { status: "submitted" },
        },
      },
      new Date("2026-12-08T15:00:00Z"),
    );
    expect(
      snap.folders[6].items.find((r) => r.id === reviews[0].id)?.completedOn,
    ).toBe("2026-12-08");
    snap = await updateCompliance(actor, matter.id, {
      side: "buyer",
      expectedRevision: snap.revision,
      operation: {
        type: "row",
        rowId: ready[1].id,
        patch: { status: "not_needed" },
      },
    });
    expect(
      snap.folders[6].items.find((r) => r.id === reviews[1].id)?.status,
    ).toBe("not_started");
  });
it("requires a linked template and current-side standard row for the composer context", () => {
  const row = complianceFolders("buyer")[1].items.find((r) => r.emailReviewId)!;
  expect(
    validateComplianceEmailContext({ side: "buyer" }, complianceEmailStepKey, {
      side: "buyer",
      rowId: row.id,
    }),
  ).toEqual({ side: "buyer", rowId: row.id });
  for (const [side, key, rowId] of [
    ["seller", complianceEmailStepKey, row.id],
    ["buyer", "closing", row.id],
    ["buyer", complianceEmailStepKey, "custom:fake"],
  ])
    expect(() =>
      validateComplianceEmailContext({ side }, key, { side: "buyer", rowId }),
    ).toThrow();
});
it("advances only on confirmed delivery, once per draft, preserving other folders, notes and later Submitted state", async () => {
  const m = await prisma.matter.create({
    data: {
      title: "Synthetic send",
      propertyAddress: "2 Synthetic Lane",
      side: "seller",
      stage: "under_contract",
      packageCode: "essentials",
      deadlineTimeZone: "America/New_York",
      details: { fileReview: { status: "confirmed" } },
    },
  });
  ids.push(m.id);
  const ready = complianceFolders("seller")[0].items.find(
    (r) => r.emailReviewId,
  )!;
  const d = await prisma.emailDraft.create({
    data: {
      matterId: m.id,
      createdById: actor.id,
      to: ["agent@example.test"],
      cc: [],
      subject: "Fake",
      body: "No email sent",
      details: { complianceContext: { side: "seller", rowId: ready.id } },
    },
  });
  for (const status of [
    "draft",
    "queued",
    "sending",
    "delivery_unknown",
    "failed",
  ]) {
    await prisma.emailDraft.update({ where: { id: d.id }, data: { status } });
    await prisma.$transaction((tx) =>
      finishComplianceEmail(tx, d.id, new Date("2026-12-08T15:00:00Z")),
    );
    expect((await getCompliance(actor, m.id)).revision).toBe(0);
  }
  await prisma.emailDraft.update({
    where: { id: d.id },
    data: {
      status: "sent",
      sentAt: new Date("2026-12-08T15:00:00Z"),
      providerMessageId: "synthetic-only-receipt",
    },
  });
  await prisma.$transaction((tx) =>
    finishComplianceEmail(tx, d.id, new Date("2026-12-08T15:00:00Z")),
  );
  let s = await getCompliance(actor, m.id);
  expect(s.folders[0].items.find((r) => r.id === ready.id)).toMatchObject({
    status: "done",
    completedOn: "2026-12-08",
  });
  expect(
    s.folders[0].items.find((r) => r.id === ready.emailReviewId)?.status,
  ).toBe("waiting_agent");
  s = await updateCompliance(actor, m.id, {
    side: "seller",
    expectedRevision: s.revision,
    operation: {
      type: "row",
      rowId: ready.emailReviewId!,
      patch: { status: "submitted", note: "Keep this" },
    },
  });
  const revision = s.revision;
  await prisma.$transaction((tx) =>
    finishComplianceEmail(tx, d.id, new Date()),
  );
  s = await getCompliance(actor, m.id);
  expect(s.revision).toBe(revision);
  expect(
    s.folders[0].items.find((r) => r.id === ready.emailReviewId),
  ).toMatchObject({ status: "submitted", note: "Keep this" });
});

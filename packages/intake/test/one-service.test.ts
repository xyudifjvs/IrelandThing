import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, it } from "vitest";
import { prisma, type Prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  serviceDisplayName,
  weatherlyServiceName,
} from "@weatherly/platform/handoff-contracts";
import { currentIntakeService } from "../src/service-policy";
import { submitIntake, saveIntakeDraft } from "../src/submission";
import { completedReference } from "./reference-fixture";
import { renderBodyFields } from "../../communications/src/field-renderer";
import { accountFileSummary } from "../../billing/src/file-summary";
import { listCatalog } from "../../billing/src/records";
import { getCompliance } from "../../matters/src/compliance/service";
const prefix = "one-service-" + randomUUID();
const actor = (role: Principal["role"]): Principal => ({
  id: prefix + role,
  role,
  name: "Synthetic one service",
  email: prefix + role + "@example.test",
  sessionId: prefix + role,
});
const owner = actor("coordinator"),
  agent = actor("agent");
const matters: string[] = [],
  drafts: string[] = [];
let catalog: Prisma.CatalogItemGetPayload<object> | null;
beforeAll(async () => {
  await prisma.user.createMany({
    data: [owner, agent].map(({ id, role, name, email }) => ({
      id,
      role,
      name,
      email,
    })),
  });
  catalog = await prisma.catalogItem.findUnique({
    where: { code: "complete" },
  });
  await prisma.catalogItem.upsert({
    where: { code: "complete" },
    create: {
      code: "complete",
      name: weatherlyServiceName,
      priceCents: 51500,
      currency: "USD",
      approved: true,
    },
    update: {
      name: weatherlyServiceName,
      priceCents: 51500,
      currency: "USD",
      approved: true,
    },
  });
});
afterAll(async () => {
  await prisma.paymentOrder.deleteMany({
    where: { matterId: { in: matters } },
  });
  await prisma.outboxJob.deleteMany({
    where: {
      OR: [
        { payload: { path: ["matterId"], string_starts_with: prefix } },
        { payload: { path: ["matterId"], equals: matters[0] ?? "" } },
        { payload: { path: ["matterId"], equals: matters[1] ?? "" } },
      ],
    },
  });
  await prisma.intakeSubmission.deleteMany({ where: { userId: agent.id } });
  await prisma.intakeDraft.deleteMany({ where: { id: { in: drafts } } });
  await prisma.matter.deleteMany({ where: { id: { in: matters } } });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: [owner.id, agent.id] } },
  });
  await prisma.user.deleteMany({ where: { id: { in: [owner.id, agent.id] } } });
  if (catalog) {
    const { updatedAt, ...data } = catalog;
    await prisma.catalogItem.update({ where: { code: "complete" }, data });
  } else await prisma.catalogItem.deleteMany({ where: { code: "complete" } });
});
it("upgrades old Weatherly reference drafts without losing their answers, uploads, step or source payload", () => {
  const raw = {
    packageCode: "essentials",
    side: "seller",
    referenceIntake: {
      version: 2,
      variant: "seller",
      step: 3,
      fields: { service: "ctc", notes: "Keep this answer" },
      uploads: { contractDocs: ["saved-document"] },
      fileNames: { "saved-document": "contract.pdf" },
    },
  };
  const before = structuredClone(raw);
  expect(currentIntakeService(raw, "weatherly")).toMatchObject({
    packageCode: "complete",
    referenceIntake: {
      variant: "seller-compliance",
      step: 3,
      fields: { service: "ctcc", notes: "Keep this answer" },
      uploads: { contractDocs: ["saved-document"] },
    },
  });
  expect(raw).toEqual(before);
  expect(currentIntakeService({ packageCode: 0 }, "weatherly")).toEqual({
    packageCode: 0,
  });
  expect(currentIntakeService(raw, "hto")).toBe(raw);
  expect(
    currentIntakeService({ ...raw, packageCode: "full_listing" }, "weatherly"),
  ).toMatchObject({ packageCode: "full_listing" });
});
it("changes labels only for Weatherly and hides HTO labels while preserving unclassified history", () => {
  expect(
    serviceDisplayName({ business: "weatherly" }, "Old Contract to Close"),
  ).toBe(weatherlyServiceName);
  expect(serviceDisplayName({ business: "hto" }, "Old")).toBe("");
  expect(serviceDisplayName({ business: null }, "Historical")).toBe(
    "Historical",
  );
});
it("omits the HTO service line without suppressing any other email content, even when hide-lines is off", () => {
  const fields = [
    {
      key: "packageName",
      label: "Service",
      value: "",
      status: "confirmed" as const,
      sourceIds: ["file"],
      optionalBlank: true,
      checklistNotNeeded: true,
    },
  ];
  expect(
    renderBodyFields(
      "Hello\nService: {{package_name}}\nKeep this line",
      fields,
      false,
    ).output,
  ).toBe("Hello\nKeep this line");
  const html = renderBodyFields(
    "<p>Hello</p><p>Service: {{package_name}}</p><p>Keep this line</p>",
    fields,
    false,
    "html",
  );
  expect(html.output).toBe("<p>Hello</p><p>Keep this line</p>");
  expect(html.missing).toEqual([]);
});
it.each(["buyer", "seller"] as const)(
  "creates a new %s Weatherly receipt at complete/$515, keeps replay immutable and provides full Compliance",
  async (side) => {
    const reference = completedReference(
      side === "seller" ? "seller-compliance" : "buyer-compliance",
    );
    reference.fields.loopAdded = "after";
    reference.fields.contractLocation = "Synthetic saved loop";
    const draft = await prisma.intakeDraft.create({
      data: {
        userId: agent.id,
        payload: {
          packageCode: "essentials",
          side,
          propertyAddress: prefix + side,
          purchaseType: "cash",
          contractSource: "dotloop",
          dotloopLoopId: "synthetic-loop",
          documentIds: [],
          clients: [],
          directContact: "copy_agent",
          title: { choice: "have" },
          hoa: "none",
          referenceIntake: {
            ...reference,
            variant: side,
            fields: { ...reference.fields, service: "ctc" },
          },
        },
      },
    });
    drafts.push(draft.id);
    const key = randomUUID(),
      result = await submitIntake(agent, draft.id, {
        expectedRevision: 1,
        idempotencyKey: key,
      });
    matters.push(result.matter.id);
    expect(result.matter).toMatchObject({
      business: "weatherly",
      packageCode: "complete",
      details: {
        serviceSnapshot: { code: "complete", priceCents: 51500 },
        complianceIncluded: true,
      },
    });
    expect(result.submission.snapshot).toMatchObject({
      packageCode: "complete",
      referenceIntake: {
        variant: side + "-compliance",
        fields: { service: "ctcc" },
      },
    });
    const replay = await submitIntake(agent, draft.id, {
      expectedRevision: 1,
      idempotencyKey: key,
    });
    expect(replay.submission).toEqual(result.submission);
    const compliance = await getCompliance(owner, result.matter.id);
    expect(compliance).toBeDefined();
    expect(
      await prisma.paymentOrder.count({
        where: { matterId: result.matter.id },
      }),
    ).toBe(0);
  },
);
it("updates an editable old Weatherly draft to complete while preserving unfinished entries", async () => {
  const draft = await prisma.intakeDraft.create({
    data: {
      userId: agent.id,
      payload: { packageCode: "essentials", notes: "Keep my work" },
    },
  });
  drafts.push(draft.id);
  const saved = await saveIntakeDraft(agent, draft.id, {
    expectedRevision: 1,
    payload: {
      packageCode: "essentials",
      notes: "Keep my work",
      side: "buyer",
    },
  });
  expect(saved.payload).toMatchObject({
    packageCode: "complete",
    notes: "Keep my work",
  });
});
it("keeps all existing fees, paid invoice amounts and stored snapshots unchanged when displaying the new name", async () => {
  const terms = {
    code: "essentials",
    name: "Contract to Close",
    priceCents: 42500,
    currency: "USD",
    revision: 1,
  };
  const file = await prisma.matter.create({
    data: {
      title: prefix,
      propertyAddress: prefix,
      business: "weatherly",
      side: "buyer",
      packageCode: "essentials",
      stage: "under_contract",
      agentId: agent.id,
      details: { serviceSnapshot: terms },
    },
  });
  matters.push(file.id);
  const order = await prisma.paymentOrder.create({
    data: {
      matterId: file.id,
      createdById: owner.id,
      idempotencyKey: randomUUID(),
      kind: "service",
      status: "paid",
      amountCents: 42500,
      snapshot: terms,
    },
  });
  const before = await prisma.matter.findUniqueOrThrow({
    where: { id: file.id },
  });
  const summary = await accountFileSummary(agent, { matterId: file.id });
  expect(summary.service).toMatchObject({
    name: weatherlyServiceName,
    amountCents: 42500,
  });
  expect(
    await prisma.paymentOrder.findUniqueOrThrow({ where: { id: order.id } }),
  ).toEqual(order);
  expect(
    await prisma.matter.findUniqueOrThrow({ where: { id: file.id } }),
  ).toEqual(before);
  expect((await listCatalog()).map((x) => x.code)).toEqual(["complete"]);
});

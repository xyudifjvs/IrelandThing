import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import { submitIntake } from "../../intake/src/submission";
import { intakeMlsInstructions } from "../../intake/src/mls-instructions";
import { completedReference } from "../../intake/test/reference-fixture";
import { startCreationReview } from "../../intake/src/creation-review/storage";
import { confirmCreationReview } from "../../intake/src/creation-review/confirm";
import { seedMatterChecklist } from "../../matters/src/checklist/persistence";
import { mergeFields } from "../src/merge-fields";
import {
  saveTransactionDetail,
  transactionDetailFields,
} from "../src/field-sources";
import { createCommunicationsService } from "../src/service";
import { renderEmailFields } from "../src/render-email-fields";
import { renderBodyFields } from "../src/field-renderer";

const prefix = `mls-${randomUUID()}`;
const actor: Principal = {
  id: prefix,
  name: "Synthetic coordinator",
  email: `${prefix}@example.test`,
  role: "coordinator",
  sessionId: prefix,
};
const agents = ["weatherly", "hto"].map((business) => ({
  id: `${prefix}-${business}`,
  name: "Synthetic Agent",
  email: `${prefix}-${business}@example.test`,
  role: "agent" as const,
  sessionId: prefix,
  business,
}));
const files: string[] = [],
  drafts: string[] = [],
  templates: string[] = [];
let oldCatalog: Awaited<ReturnType<typeof prisma.catalogItem.findUnique>>;
const service = createCommunicationsService();
const instructions =
  "Selling agent: Taylor Agent\nCo-selling agent: Chris Agent";
beforeAll(async () => {
  await prisma.user.createMany({
    data: [actor, ...agents].map(({ id, name, email, role }) => ({
      id,
      name,
      email,
      role,
    })),
  });
  await prisma.rosterAgent.createMany({
    data: agents.map((a) => ({
      id: a.id,
      userId: a.id,
      name: a.name,
      business: a.business as "hto" | "weatherly",
    })),
  });
  oldCatalog = await prisma.catalogItem.findUnique({
    where: { code: "complete" },
  });
  await prisma.catalogItem.upsert({
    where: { code: "complete" },
    create: {
      code: "complete",
      name: "Synthetic complete",
      priceCents: 50000,
      approved: true,
    },
    update: { approved: true },
  });
});
afterAll(async () => {
  const receipts = await prisma.intakeSubmission.findMany({
    where: { draftId: { in: drafts } },
    select: { id: true },
  });
  await prisma.creationReview.deleteMany({ where: { ownerId: actor.id } });
  await prisma.outboxJob.deleteMany({
    where: {
      idempotencyKey: {
        in: receipts.flatMap((r) => [
          `intake-submitted:${r.id}`,
          `intake-received:${r.id}`,
        ]),
      },
    },
  });
  await prisma.intakeSubmission.deleteMany({
    where: { draftId: { in: drafts } },
  });
  await prisma.intakeDraft.deleteMany({ where: { id: { in: drafts } } });
  await prisma.matter.deleteMany({ where: { id: { in: files } } });
  await prisma.communicationTemplate.deleteMany({
    where: { id: { in: templates } },
  });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: [actor.id, ...agents.map((a) => a.id)] } },
  });
  await prisma.rosterAgent.deleteMany({
    where: { id: { in: agents.map((a) => a.id) } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: [actor.id, ...agents.map((a) => a.id)] } },
  });
  if (oldCatalog)
    await prisma.catalogItem.update({
      where: { code: "complete" },
      data: { approved: oldCatalog.approved },
    });
  else await prisma.catalogItem.delete({ where: { code: "complete" } });
});
async function intake(
  side: "buyer" | "seller",
  business: "weatherly" | "hto",
  answer: "yes" | "no" = "yes",
) {
  const agent = agents.find((a) => a.business === business)!;
  const reference = completedReference(`${side}-compliance`);
  reference.fields.mls = answer;
  reference.fields.mls_sell = "Taylor Agent";
  reference.fields.mls_cosell = "Chris Agent";
  const draft = await prisma.intakeDraft.create({
    data: {
      userId: agent.id,
      payload: {
        packageCode: "complete",
        side,
        propertyAddress: "1420 Synthetic Lane",
        purchaseType: "cash",
        contractSource: "dotloop",
        documentIds: [],
        clients: [],
        directContact: "copy_agent",
        title: { choice: side === "seller" ? "mls" : "listing_agent" },
        hoa: "none",
        gift: { requested: false },
        broker: { pre1978: false, ownChecklist: false },
        referenceIntake: reference,
      },
    },
  });
  drafts.push(draft.id);
  const request = { expectedRevision: 1, idempotencyKey: randomUUID() };
  const result = await submitIntake(agent, draft.id, request);
  files.push(result.matter.id);
  return { ...result, agent, draft, request };
}
async function confirmed(
  side: "buyer" | "seller" = "buyer",
  business: "weatherly" | "hto" = "weatherly",
) {
  const m = await prisma.matter.create({
    data: {
      title: "Synthetic MLS",
      propertyAddress: "123 Synthetic Lane",
      side,
      business,
      packageCode: business === "hto" ? "hto_included" : "complete",
      agentId: agents[0].id,
      details: {
        referenceIntake: {
          fields: { mls: "yes", mls_sell: "Old intake answer" },
        },
      },
    },
  });
  files.push(m.id);
  return m;
}
const mlsField = async (id: string) =>
  (await mergeFields(actor, id)).find(
    (f) => f.key === "mls_closing_instructions",
  )!;
const hooks = {
  seedChecklist: seedMatterChecklist,
  async seedPeople() {},
  async afterConfirm() {},
};
it.each([
  ["buyer", "weatherly"],
  ["seller", "weatherly"],
  ["buyer", "hto"],
  ["seller", "hto"],
] as const)(
  "captures only Weatherly's %s intake on creation (%s) and never repeats it",
  async (side, business) => {
    const result = await intake(side, business);
    const expected = business === "weatherly" ? instructions : "";
    expect(result.matter.details).toMatchObject({
      mergeFieldValues: { mls_closing_instructions: expected },
    });
    const review = await startCreationReview(actor, {
      intakeId: result.submission.id,
      requestId: randomUUID(),
    });
    const body = {
      expectedRevision: review.revision,
      requestId: randomUUID(),
      business: {
        business,
        packageCode: business === "hto" ? "hto_included" : "complete",
      },
      facts: {
        title: "Synthetic MLS",
        propertyAddress: "1420 Synthetic Lane",
        side,
        agentId: result.agent.id,
        agentRosterId: result.agent.id,
        purchaseType: "cash",
        purchasePriceCents: null,
        acceptance: null,
      },
      people: [],
      dates: [],
    };
    await confirmCreationReview(actor, review.id, body, hooks);
    expect(
      (await transactionDetailFields(actor, result.matter.id)).find(
        (f) => f.key === "mls_closing_instructions",
      ),
    ).toMatchObject({ label: "MLS closing instructions", value: expected });
    await saveTransactionDetail(actor, result.matter.id, {
      key: "mls_closing_instructions",
      value: "Edited for this property\nKeep both lines",
      expectedValue: expected,
    });
    expect((await mlsField(result.matter.id)).value).toBe(
      "Edited for this property\nKeep both lines",
    );
    await submitIntake(result.agent, result.draft.id, result.request);
    await confirmCreationReview(actor, review.id, body, hooks);
    expect((await mlsField(result.matter.id)).value).toBe(
      "Edited for this property\nKeep both lines",
    );
    await saveTransactionDetail(actor, result.matter.id, {
      key: "mls_closing_instructions",
      value: "",
      expectedValue: "Edited for this property\nKeep both lines",
    });
    await submitIntake(result.agent, result.draft.id, result.request);
    await confirmCreationReview(actor, review.id, body, hooks);
    expect(await mlsField(result.matter.id)).toMatchObject({
      value: null,
      optionalBlank: true,
    });
  },
);
it("starts blank for no answer, declined instructions and every older/manual file; isolates files with the same agent", async () => {
  expect(intakeMlsInstructions("weatherly")).toBe("");
  const declined = await intake("buyer", "weatherly", "no");
  expect(declined.matter.details).toMatchObject({
    mergeFieldValues: { mls_closing_instructions: "" },
  });
  for (const side of ["buyer", "seller"] as const)
    for (const business of ["weatherly", "hto"] as const) {
      const m = await confirmed(side, business);
      expect(await mlsField(m.id)).toMatchObject({
        value: null,
        optionalBlank: true,
      });
      await saveTransactionDetail(actor, m.id, {
        key: "mls_closing_instructions",
        value: `${side} ${business}`,
        expectedValue: "",
      });
      expect((await mlsField(m.id)).value).toBe(`${side} ${business}`);
    }
  expect((await mlsField(files[files.length - 4])).value).toBe(
    "buyer weatherly",
  );
});
it.each(["plain", "html"] as const)(
  "hides blank MLS lines only with the setting on in actual %s templates and composer previews",
  async (bodyFormat) => {
    const m = await confirmed();
    const body =
      bodyFormat === "html"
        ? "<p>Keep before</p><p><strong>MLS:</strong> <em>{{mls_closing_instructions}}</em></p><p>Keep after</p>"
        : "Keep before\nMLS: {{mls_closing_instructions}}\nKeep after";
    for (const hide of [false, true]) {
      const t = await service.saveTemplate(actor, {
        name: `${prefix}-${bodyFormat}-${hide}`,
        side: "both",
        phase: "general",
        subject: "MLS",
        body,
        bodyFormat,
        hideNotNeededLines: hide,
      });
      templates.push(t.id);
      const preview = await service.renderTemplate(actor, t.id, {
        matterId: m.id,
      });
      const composer = await renderEmailFields(
        actor,
        m.id,
        "MLS",
        body,
        undefined,
        {},
        t.id,
        bodyFormat,
      );
      for (const result of [preview, composer]) {
        expect(result.body.includes("MLS:")).toBe(!hide);
        expect(result.body).toContain("Keep before");
        expect(result.body).toContain("Keep after");
        expect(result.body).not.toContain("{{");
        expect(result.missingFields).toEqual([]);
      }
      if (bodyFormat === "html")
        expect(composer.previewBody).not.toContain("Missing");
      await saveTransactionDetail(actor, m.id, {
        key: "mls_closing_instructions",
        value: "Close under Taylor\nCo-selling: Chris <Agent>",
        expectedValue: "",
      });
      const filled = await service.renderTemplate(actor, t.id, {
        matterId: m.id,
      });
      expect(filled.body).toContain("MLS:");
      expect(filled.body).toContain(
        bodyFormat === "html" ? "Chris &lt;Agent&gt;" : "Chris <Agent>",
      );
      expect(filled.body).toContain(
        bodyFormat === "html" ? "<br />" : "\nCo-selling",
      );
      await saveTransactionDetail(actor, m.id, {
        key: "mls_closing_instructions",
        value: "",
        expectedValue: "Close under Taylor\nCo-selling: Chris <Agent>",
      });
    }
  },
);
it("handles rich-text soft breaks and list lines without hiding other blank fields", () => {
  const fields = [
    {
      key: "mls_closing_instructions",
      label: "MLS",
      value: null,
      status: "unknown" as const,
      sourceIds: [],
      optionalBlank: true,
    },
    {
      key: "utility_list",
      label: "Utilities",
      value: null,
      status: "unknown" as const,
      sourceIds: [],
    },
  ];
  const rendered = renderBodyFields(
    "<p>Keep first<br><strong>MLS: {{mls_closing_instructions}}</strong><br>Keep last</p><ul><li>MLS: {{mls_closing_instructions}}</li><li>Utilities: {{utility_list}}</li></ul>",
    fields,
    true,
    "html",
  );
  expect(rendered.output).toBe(
    "<p>Keep first<br />Keep last</p><ul><li>Utilities: </li></ul>",
  );
  expect(rendered.missing).toEqual(["utility_list"]);
});
it("retains the full intake answer when editing and keeps revision/read-only protections", async () => {
  const m = await confirmed();
  const long = "S".repeat(20000) + "\n" + "C".repeat(20000);
  await saveTransactionDetail(actor, m.id, {
    key: "mls_closing_instructions",
    value: long,
    expectedValue: "",
  });
  expect((await mlsField(m.id)).value).toBe(long);
  await expect(
    saveTransactionDetail(actor, m.id, {
      key: "mls_closing_instructions",
      value: "Stale edit",
      expectedValue: "",
    }),
  ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  await expect(
    saveTransactionDetail(actor, m.id, {
      key: "utility_list",
      value: "X".repeat(8001),
      expectedValue: "",
    }),
  ).rejects.toBeTruthy();
  await prisma.matter.update({
    where: { id: m.id },
    data: { stage: "closed" },
  });
  await expect(
    saveTransactionDetail(actor, m.id, {
      key: "mls_closing_instructions",
      value: "",
      expectedValue: long,
    }),
  ).rejects.toMatchObject({ code: "TRANSACTION_READ_ONLY" });
});

import { randomUUID } from "node:crypto";
import { defaultEmailRecipients } from "../../../apps/web/app/(workspace)/workspace/_features/emails/recipient-defaults";
import { beforeAll, afterAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import { encryptSecret, type Principal } from "@weatherly/platform";
import {
  addMatterPerson,
  updateMatterPerson,
} from "../../matters/src/people/commands";
import { createCommunicationsService } from "../src/service";
import { createCommunicationJobHandlers } from "../src/jobs";
import { seedPlaceholderEmailTemplates } from "../src/placeholder-templates";

const run = randomUUID();
const owner: Principal = {
  id: `r07-owner-${run}`,
  email: `owner-${run}@example.test`,
  name: "Synthetic coordinator",
  role: "coordinator",
  sessionId: run,
};
const oldEmail = "old-lender@example.test";
const newEmail = "new-lender@example.test";
const outside = "new-recipient@example.test";
const matterIds: string[] = [];
const templateIds: string[] = [];
const sent: unknown[] = [];
const tokens = {
  access_token: "synthetic",
  refresh_token: "synthetic",
  expiry_date: Date.now() + 600000,
};
const service = createCommunicationsService({
  config: {
    enabled: true,
    outboundEnabled: true,
    mailbox: "ireland@weatherlytc.com",
    clientId: "synthetic",
    clientSecret: "synthetic",
    redirectUri: "http://127.0.0.1/callback",
  },
  provider: {
    authorizationUrl: () => {
      throw new Error("Unexpected OAuth");
    },
    exchange: async () => {
      throw new Error("Unexpected OAuth");
    },
    revoke: async () => {
      throw new Error("Unexpected revocation");
    },
    async request<T>(
      _tokens: unknown,
      endpoint: string,
      _method?: "GET" | "POST",
      body?: unknown,
    ) {
      expect(endpoint).toBe("/messages/send");
      sent.push(body);
      return {
        tokens,
        data: {
          id: `synthetic-${run}-${sent.length}`,
          threadId: `synthetic-thread-${sent.length}`,
        } as T,
      };
    },
  },
});
const jobs = createCommunicationJobHandlers(service);

beforeAll(async () => {
  await prisma.user.create({
    data: {
      id: owner.id,
      email: owner.email,
      name: owner.name,
      role: owner.role,
    },
  });
  await prisma.integrationConnection.create({
    data: {
      ownerId: owner.id,
      provider: "gmail",
      status: "connected",
      displayEmail: "ireland@weatherlytc.com",
      credentials: encryptSecret(JSON.stringify(tokens)),
    },
  });
});

afterAll(async () => {
  await prisma.emailThread.deleteMany({ where: { ownerId: owner.id } });
  await prisma.emailDraft.deleteMany({ where: { createdById: owner.id } });
  await prisma.matter.deleteMany({ where: { id: { in: matterIds } } });
  await prisma.communicationTemplate.deleteMany({
    where: { id: { in: templateIds } },
  });
  await prisma.integrationConnection.deleteMany({
    where: { ownerId: owner.id },
  });
  await prisma.auditEvent.deleteMany({ where: { actorId: owner.id } });
  await prisma.outboxJob.deleteMany({
    where: {
      topic: "gmail.send",
      payload: { path: ["ownerId"], equals: owner.id },
    },
  });
  await prisma.user.delete({ where: { id: owner.id } });
});

async function file(checklistVersion: number | null = 1) {
  const row = await prisma.matter.create({
    data: {
      title: "Synthetic email review",
      propertyAddress: "1 Synthetic Lane",
      side: "buyer",
      packageCode: "essentials",
      checklistVersion,
      details:
        checklistVersion === null
          ? { contacts: [{ role: "lender", email: oldEmail }] }
          : {},
    },
  });
  matterIds.push(row.id);
  return row;
}

async function template(extra: Record<string, unknown> = {}) {
  const row = await service.saveTemplate(owner, {
    name: `Synthetic template ${run}`,
    side: "buyer",
    phase: "closing",
    subject: "Reviewed subject",
    body: "Reviewed wording",
    ...extra,
  });
  templateIds.push(row.id);
  return row;
}

function draft(
  matterId: string,
  to: string,
  binding?: { id: string; revision: number },
) {
  return service.createDraft(owner, {
    matterId,
    to: [to],
    subject: "Reviewed subject",
    body: "Coordinator’s saved wording",
    ...(binding
      ? { templateId: binding.id, templateRevision: binding.revision }
      : {}),
  });
}

function approve(row: { id: string; revision: number }) {
  return service.queueSend(owner, row.id, {
    revision: row.revision,
    confirmed: true,
  });
}

function dispatch(row: { id: string; sendKey: string | null }) {
  return jobs["gmail.send"]({
    draftId: row.id,
    ownerId: owner.id,
    sendKey: row.sendKey,
  });
}

it("requires saved recipient evidence and never reclassifies a replaced file recipient as an outsider", async () => {
  const matter = await file();
  const old = await addMatterPerson(owner, matter.id, {
    name: "Old lender",
    role: "lender",
    email: oldEmail,
    phone: "",
  });
  const stale = await draft(matter.id, oldEmail);
  const alreadyApproved = await approve(await draft(matter.id, oldEmail));
  const current = await addMatterPerson(owner, matter.id, {
    name: "New lender",
    role: "lender",
    email: newEmail,
    phone: "",
    replace: { id: old.id, expectedRevision: old.revision },
  });
  await expect(approve(stale)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
  await expect(dispatch(alreadyApproved)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
  expect(sent).toHaveLength(0);
  expect(
    await prisma.businessContact.count({
      where: { ownerId: owner.id, email: oldEmail, usageCount: { gt: 1 } },
    }),
  ).toBe(0);
  const corrected = await service.updateDraft(owner, stale.id, {
    expectedRevision: stale.revision,
    to: [newEmail],
  });
  const renamed = await updateMatterPerson(owner, matter.id, current.id, {
    expectedRevision: current.revision,
    name: "Corrected lender",
  });
  expect(renamed).toMatchObject({ revision: current.revision + 1 });
  await expect(approve(corrected)).rejects.toMatchObject({
    code: "RECIPIENT_POLICY_CHANGED",
  });
  const outsider = await approve(await draft(matter.id, outside));
  await dispatch(outsider);
  await dispatch(outsider);
  expect(sent).toHaveLength(1);
  expect(
    await prisma.matterContact.count({
      where: { matterId: matter.id, email: outside },
    }),
  ).toBe(0);
});

it("records a freshly entered former non-client without reviving saved or queued evidence", async () => {
  const matter = await file();
  const lender = {
    name: "Previous lender",
    role: "lender",
    email: oldEmail,
    phone: "",
  };
  const first = await addMatterPerson(owner, matter.id, lender);
  const stale = await draft(matter.id, oldEmail);
  const next = await addMatterPerson(owner, matter.id, {
    ...lender,
    email: newEmail,
    replace: { id: first.id, expectedRevision: first.revision },
  });
  await expect(
    service.updateDraft(owner, stale.id, {
      expectedRevision: stale.revision,
      to: [oldEmail],
    }),
  ).rejects.toMatchObject({ code: "RECIPIENT_RETIRED" });
  const binding = await template();
  const composed = {
    matterId: matter.id,
    templateId: binding.id,
    templateRevision: binding.revision,
    to: [oldEmail],
    subject: "Explicit former lender follow-up",
    body: "New message for a separately reviewed recipient",
  };
  await expect(
    service.createDraft(owner, { ...composed, enteredRecipients: [] }),
  ).rejects.toMatchObject({ code: "RECIPIENT_RETIRED" });

  const fresh = await draft(matter.id, oldEmail);
  const edited = await service.updateDraft(owner, fresh.id, {
    expectedRevision: fresh.revision,
    body: "Revised wording for the same deliberately entered address",
  });
  const priorSends = sent.length;
  await dispatch(await approve(edited));
  expect(sent).toHaveLength(priorSends + 1);

  const typed = await service.createDraft(owner, {
    ...composed,
    enteredRecipients: [oldEmail],
  });
  const approved = await approve(typed);
  const saved = await draft(matter.id, oldEmail);
  const restoredAddress = await addMatterPerson(owner, matter.id, {
    ...lender,
    replace: { id: next.id, expectedRevision: next.revision },
  });
  await expect(approve(saved)).rejects.toMatchObject({
    code: "RECIPIENT_POLICY_CHANGED",
  });
  await addMatterPerson(owner, matter.id, {
    ...lender,
    email: newEmail,
    replace: {
      id: restoredAddress.id,
      expectedRevision: restoredAddress.revision,
    },
  });
  await expect(approve(saved)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
  await expect(
    service.updateDraft(owner, saved.id, {
      expectedRevision: saved.revision,
      to: [oldEmail],
    }),
  ).rejects.toMatchObject({ code: "RECIPIENT_RETIRED" });
  await expect(dispatch(approved)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
  expect(sent).toHaveLength(priorSends + 1);
  await expect(
    approve(await draft(matter.id, oldEmail)),
  ).resolves.toMatchObject({
    status: "queued",
  });
});

it("offers template clients unless the file specifically requests agent-only contact", () => {
  const buyer = {
    role: "buyer_client",
    name: "Buyer",
    email: "buyer@example.test",
  };
  const agent = {
    role: "my_agent",
    name: "Agent",
    email: "agent@example.test",
  };
  const defaults = (preference: unknown) =>
    defaultEmailRecipients([buyer, agent], ["client", "agent"], preference);
  expect(defaults(undefined)).toEqual([buyer, agent]);
  expect(defaults("copy_agent")).toEqual([buyer, agent]);
  expect(defaults("through_agent")).toEqual([agent]);
  expect(defaults(false)).toEqual([agent]);
});

it.each([{}, { directContact: "copy_agent" }])(
  "supports direct, manually approved delivery on files without an assigned agent %j",
  async (details) => {
    const matter = await file();
    await prisma.matter.update({ where: { id: matter.id }, data: { details } });
    const to = "buyer@example.test";
    await addMatterPerson(owner, matter.id, {
      name: "Current buyer",
      role: "buyer_client",
      email: to,
      phone: "",
    });
    const before = sent.length;
    const saved = await draft(matter.id, to);
    expect(saved.cc).toEqual([]);
    expect(saved.details).toMatchObject({
      requiresDirectClientApproval: false,
    });
    await expect(
      service.queueSend(owner, saved.id, {
        revision: saved.revision,
        confirmed: false,
      }),
    ).rejects.toThrow();
    const queued = await approve(saved);
    expect(sent).toHaveLength(before);
    await dispatch(queued);
    await dispatch(queued);
    expect(sent).toHaveLength(before + 1);
    const raw = Buffer.from(
      (sent[before] as { raw: string }).raw,
      "base64url",
    ).toString();
    expect(raw).toContain("To: " + to);
    expect(raw).not.toMatch(/^Cc:/im);
  },
);

it("shows and validates the assigned roster copy even without a linked agent account", async () => {
  const matter = await file();
  const copy = `roster-${run}@example.test`;
  const agent = await prisma.rosterAgent.create({
    data: { name: "Assigned roster agent", email: copy, normalizedEmail: copy },
  });
  try {
    await prisma.matter.update({
      where: { id: matter.id },
      data: {
        agentRosterId: agent.id,
        agentId: null,
        details: { directContact: "copy_agent" },
      },
    });
    const buyer = "buyer@example.test";
    await addMatterPerson(owner, matter.id, {
      name: "Current client",
      role: "client",
      email: buyer,
      phone: "",
    });
    const before = sent.length;
    const saved = await draft(matter.id, buyer);
    expect(saved.to).toEqual([buyer]);
    expect(saved.cc).toEqual([copy]);
    const edited = await service.updateDraft(owner, saved.id, {
      expectedRevision: saved.revision,
      cc: [copy],
    });
    expect(edited.cc).toEqual([copy]);
    expect(sent).toHaveLength(before);
    const queued = await approve(edited);
    await dispatch(queued);
    const raw = Buffer.from(
      (sent[before] as { raw: string }).raw,
      "base64url",
    ).toString();
    expect(raw).toContain("To: " + buyer);
    expect(raw).toContain("Cc: " + copy);
    const stale = await approve(await draft(matter.id, buyer));
    await prisma.rosterAgent.update({
      where: { id: agent.id },
      data: { archivedAt: new Date() },
    });
    await expect(dispatch(stale)).rejects.toMatchObject({
      code: "AGENT_EMAIL_REQUIRED",
    });
    expect(sent).toHaveLength(before + 1);
  } finally {
    await prisma.matter.update({
      where: { id: matter.id },
      data: { agentRosterId: null },
    });
    await prisma.rosterAgent.delete({ where: { id: agent.id } });
  }
});

it("binds the through-agent exception to one approved draft, including clients in Cc", async () => {
  const matter = await file();
  await prisma.matter.update({
    where: { id: matter.id },
    data: { details: { directContact: "through_agent" } },
  });
  const buyer = "buyer@example.test";
  await addMatterPerson(owner, matter.id, {
    name: "Current client",
    role: "client",
    email: buyer,
    phone: "",
  });
  const before = sent.length;
  const start = await draft(matter.id, outside);
  const edited = await service.updateDraft(owner, start.id, {
    expectedRevision: start.revision,
    cc: [buyer],
  });
  expect(edited.details).toMatchObject({ requiresDirectClientApproval: true });
  await expect(approve(edited)).rejects.toMatchObject({
    code: "CLIENT_CONTACT_RESTRICTED",
  });
  const queued = await service.queueSend(owner, edited.id, {
    revision: edited.revision,
    confirmed: true,
    confirmDirectClient: true,
  });
  expect(queued.details).toMatchObject({
    approvedSnapshot: { approvedDirectClient: true, cc: [buyer] },
  });
  expect(sent).toHaveLength(before);
  await dispatch(queued);
  expect(sent).toHaveLength(before + 1);
  const raw = Buffer.from(
    (sent[before] as { raw: string }).raw,
    "base64url",
  ).toString();
  expect(raw).toContain("To: " + outside);
  expect(raw).toContain("Cc: " + buyer);
  const next = await draft(matter.id, buyer);
  await expect(approve(next)).rejects.toMatchObject({
    code: "CLIENT_CONTACT_RESTRICTED",
  });
  expect(sent).toHaveLength(before + 1);
});

it("keeps retired client addresses blocked even when direct contact is allowed", async () => {
  const matter = await file();
  const client = await addMatterPerson(owner, matter.id, {
    name: "Previous client",
    role: "buyer_client",
    email: oldEmail,
    phone: "",
  });
  await updateMatterPerson(
    owner,
    matter.id,
    client.id,
    { expectedRevision: client.revision },
    true,
  );
  await expect(draft(matter.id, oldEmail)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
  await prisma.matter.update({
    where: { id: matter.id },
    data: { details: { directContact: "copy_agent" } },
  });
  await expect(draft(matter.id, oldEmail)).rejects.toMatchObject({
    code: "RECIPIENT_RETIRED",
  });
});

it("blocks placeholders at legacy approval and dispatch while allowing the draft to be recovered", async () => {
  const matter = await file(null);
  const blocked = await template({ isPlaceholder: true });
  await expect(
    approve(await draft(matter.id, oldEmail, blocked)),
  ).rejects.toMatchObject({ code: "TEMPLATE_PLACEHOLDER" });
  const approved = await template({ isPlaceholder: false });
  const queued = await approve(await draft(matter.id, oldEmail, approved));
  const priorSends = sent.length;
  await prisma.communicationTemplate.update({
    where: { id: approved.id },
    data: { isPlaceholder: true },
  });
  await expect(dispatch(queued)).rejects.toMatchObject({
    code: "TEMPLATE_PLACEHOLDER",
  });
  expect(sent).toHaveLength(priorSends);
  const recovered = await prisma.emailDraft.findUniqueOrThrow({
    where: { id: queued.id },
  });
  expect(recovered).toMatchObject({
    status: "draft",
    sendKey: null,
    approvedAt: null,
    details: { sendFailure: "TEMPLATE_PLACEHOLDER" },
  });
  await expect(
    service.deleteDraft(owner, recovered.id, recovered.revision),
  ).resolves.toEqual({ cancelled: true });
});

it("releases a template work slot on a definite rejection and preserves draft wording across package changes", async () => {
  const matter = await file();
  const prior = await template({ serviceGroup: "buyer_ctc" });
  const current = await template({ serviceGroup: "buyer_compliance" });
  const stale = await approve(await draft(matter.id, outside, prior));
  await prisma.matter.update({
    where: { id: matter.id },
    data: { revision: { increment: 1 }, propertyAddress: "2 Synthetic Lane" },
  });
  await expect(dispatch(stale)).rejects.toMatchObject({
    code: "SOURCE_MATTER_CHANGED",
  });
  const next = await draft(matter.id, outside, prior);
  expect(next.workItemId).toBe(stale.workItemId);
  const replacement = await approve(next);
  expect(replacement).toMatchObject({
    status: "queued",
    workItemId: stale.workItemId,
  });
  await prisma.matter.update({
    where: { id: matter.id },
    data: { revision: { increment: 1 } },
  });
  await expect(dispatch(replacement)).rejects.toMatchObject({
    code: "SOURCE_MATTER_CHANGED",
  });
  await prisma.$transaction(async (tx) => {
    await tx.matter.update({
      where: { id: matter.id },
      data: { packageCode: "complete", revision: { increment: 1 } },
    });
    await service.refreshTemplateDrafts(owner, matter.id, tx);
  });
  const marked = await prisma.emailDraft.findUniqueOrThrow({
    where: { id: next.id },
  });
  expect(marked).toMatchObject({
    body: "Coordinator’s saved wording",
    details: { reviewNeeded: true },
  });
  expect(
    (marked.details as Record<string, unknown>).templateNeedsRebind,
  ).not.toBe(true);
  // Package changes no longer force a different same-side template.
  await expect(
    service.renderTemplate(owner, prior.id, { matterId: matter.id }),
  ).resolves.toMatchObject({ templateId: prior.id });
  await prisma.emailDraft.update({
    where: { id: marked.id },
    data: {
      details: {
        ...(marked.details as Record<string, unknown>),
        complianceContext: {
          side: "buyer",
          rowId: "02.submit-for-review.email-agent",
        },
      },
    },
  });
  const rebound = await service.resetTemplate(owner, marked.id, {
    expectedRevision: marked.revision,
    templateId: current.id,
  });
  expect(
    (rebound.details as Record<string, unknown>).complianceContext,
  ).toBeNull();
  expect(rebound.body).toBe(marked.body);
  expect(rebound.workItemId).not.toBe(stale.workItemId);
  await expect(approve(rebound)).resolves.toMatchObject({ status: "queued" });
});

it("creates editable placeholders once and preserves archived and existing templates on setup replay", async () => {
  const own = await template();
  const prefix = "weatherly-email-placeholder-";
  await seedPlaceholderEmailTemplates();
  const rows = await prisma.communicationTemplate.findMany({
    where: { id: { startsWith: prefix } },
  });
  templateIds.push(...rows.map(({ id }) => id));
  expect(new Set(rows.map(({ side }) => side))).toEqual(
    new Set(["buyer", "seller"]),
  );
  expect(rows.every(({ isPlaceholder }) => isPlaceholder)).toBe(true);
  const [first] = rows;
  await prisma.communicationTemplate.update({
    where: { id: first.id },
    data: { active: false },
  });
  expect(await seedPlaceholderEmailTemplates()).toEqual({ count: 0 });
  expect(
    await prisma.communicationTemplate.findUniqueOrThrow({
      where: { id: first.id },
    }),
  ).toMatchObject({ active: false });
  expect(
    await prisma.communicationTemplate.findUniqueOrThrow({
      where: { id: own.id },
    }),
  ).toEqual(own);
});

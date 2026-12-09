import type { Credentials } from "google-auth-library";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import { encryptSecret, type Principal } from "@weatherly/platform";
import { createCommunicationsService } from "../src/service";
import { GMAIL_SCOPES, type GmailProvider } from "../src/gateway";
import { saveTemplate, renderInDb } from "../src/templates";
import { fillGeneralFields } from "../src/general-fields";
import {
  previewGeneral,
  createGeneral,
  queueGeneral,
  sendGeneralJob,
  generalSendTopic,
} from "../src/general-email";
import { expandSignatureBlocks } from "../src/signature-html";
import {
  saveRecurring,
  listRecurring,
  deleteRecurring,
  materializeRecurringTodos,
} from "../../matters/src/private-notes/recurring";
import {
  listPrivateTodos,
  setPrivateTodoCompletion,
} from "../../matters/src/private-notes/service";
const prefix = "general-" + randomUUID(),
  owner: Principal = {
    id: prefix,
    email: prefix + "@example.test",
    name: "Synthetic General",
    role: "coordinator",
    sessionId: prefix,
  },
  agent = {
    ...owner,
    id: prefix + "-agent",
    email: prefix + "-agent@example.test",
    role: "agent" as const,
  };
const ids: string[] = [],
  templates: string[] = [],
  matters: string[] = [];
let sends = 0,
  fail = false,
  aliases = true;
const rawMime: string[] = [];
const scopes = [
  ...GMAIL_SCOPES,
  "https://www.googleapis.com/auth/gmail.settings.basic",
];
const tokens = {
  access_token: "synthetic-access",
  refresh_token: "synthetic-refresh",
  scope: scopes.join(" "),
  expiry_date: Date.now() + 3600000,
};
const provider: GmailProvider = {
  authorizationUrl: () => "https://accounts.google.com/synthetic",
  exchange: async () => tokens,
  revoke: async () => {},
  request: async <T>(
    _t: Credentials,
    path: string,
    _method?: "GET" | "POST",
    body?: unknown,
  ) => {
    let data: unknown;
    if (path === "/settings/sendAs")
      data = {
        sendAs: aliases
          ? [
              {
                sendAsEmail: "office@hometeamohio.com",
                verificationStatus: "accepted",
              },
            ]
          : [],
      };
    else if (path === "/messages/send") {
      sends++;
      rawMime.push(
        Buffer.from((body as { raw: string }).raw, "base64url").toString(),
      );
      if (fail) throw Error("Synthetic uncertain dispatch");
      data = {
        id: prefix + "-" + sends,
        threadId: prefix + "-thread-" + sends,
      };
    } else if (path.startsWith("/messages?")) data = { messages: [] };
    else throw Error("Unexpected provider path " + path);
    return { data: data as T, tokens };
  },
};
const service = createCommunicationsService({
  config: {
    enabled: true,
    outboundEnabled: true,
    mailbox: "ireland@weatherlytc.com",
    clientId: "synthetic",
    clientSecret: "synthetic",
    redirectUri: "http://localhost/synthetic",
  },
  provider,
});
const weatherly = "<table><tr><td>Weatherly saved signature</td></tr></table>",
  hto = "<table><tr><td>HTO saved signature</td></tr></table>";
beforeAll(async () => {
  await prisma.user.createMany({
    data: [owner, agent].map(({ id, email, name, role }) => ({
      id,
      email,
      name,
      role,
    })),
  });
  await prisma.mergeFieldSettings.create({
    data: {
      ownerId: owner.id,
      signature: weatherly,
      signatureFormat: "html",
      signatureMode: "html",
      htoSignature: hto,
      htoSignatureFormat: "html",
      htoSignatureMode: "html",
    },
  });
  await prisma.integrationConnection.create({
    data: {
      provider: "gmail",
      ownerId: owner.id,
      status: "connected",
      displayEmail: "ireland@weatherlytc.com",
      credentials: encryptSecret(JSON.stringify(tokens)),
      scopes,
    },
  });
});
afterAll(async () => {
  await prisma.outboxJob.deleteMany({
    where: {
      topic: generalSendTopic,
      payload: { path: ["ownerId"], equals: owner.id },
    },
  });
  await prisma.generalEmail.deleteMany({ where: { ownerId: owner.id } });
  await prisma.emailThread.deleteMany({ where: { ownerId: owner.id } });
  await prisma.privateTodo.deleteMany({ where: { ownerId: owner.id } });
  await prisma.recurringTodo.deleteMany({ where: { ownerId: owner.id } });
  await prisma.communicationTemplate.deleteMany({
    where: { name: { startsWith: prefix } },
  });
  await prisma.matter.deleteMany({ where: { id: { in: matters } } });
  await prisma.auditEvent.deleteMany({ where: { actorId: owner.id } });
  await prisma.mergeFieldSettings.deleteMany({ where: { ownerId: owner.id } });
  await prisma.integrationConnection.deleteMany({
    where: { ownerId: owner.id },
  });
  await prisma.user.deleteMany({ where: { id: { in: [owner.id, agent.id] } } });
});
async function template() {
  const t = await saveTemplate(owner, {
    name: prefix + " template " + templates.length,
    side: "general",
    phase: "general",
    subject: "Week of {{week_of}}",
    body: "<p>Hello for {{week_of}}</p>",
    bodyFormat: "html",
    sendFromBusiness: "hto",
    defaultTo: ["team@example.test"],
  });
  templates.push(t.id);
  return t;
}
function input(patch: Record<string, unknown> = {}) {
  return {
    sendFromBusiness: "weatherly",
    to: ["recipient@example.test"],
    cc: [],
    subject: "General message",
    body: "<p>Manually composed.</p>",
    templateId: null,
    todoId: null,
    ...patch,
  };
}
async function draft(patch: Record<string, unknown> = {}) {
  const data = input(patch),
    p = await previewGeneral(owner, data);
  return createGeneral(owner, {
    ...data,
    previewFingerprint: p.previewFingerprint,
  });
}
it("limits General merge fields to week_of and uses the current Ohio Monday", async () => {
  expect(
    fillGeneralFields("{{week_of}}", new Date("2026-12-14T01:00:00Z")),
  ).toBe("12/7/26");
  expect(
    fillGeneralFields("{{week_of}}", new Date("2026-12-14T15:00:00Z")),
  ).toBe("12/14/26");
  await expect(
    saveTemplate(owner, {
      name: prefix + " invalid",
      side: "general",
      phase: "general",
      subject: "{{property_address}}",
      body: "Hello",
    }),
  ).rejects.toMatchObject({ code: "GENERAL_FIELD_NOT_ALLOWED" });
  const t = await template();
  expect(t).toMatchObject({
    side: "general",
    recipientGroup: null,
    linkedStepKey: null,
    recipientRoles: [],
    hideNotNeededLines: false,
    defaultTo: ["team@example.test"],
  });
  const m = await prisma.matter.create({
    data: {
      title: prefix,
      propertyAddress: "Synthetic",
      side: "buyer",
      packageCode: "essentials",
    },
  });
  matters.push(m.id);
  await expect(
    renderInDb(owner, t.id, { matterId: m.id }),
  ).rejects.toMatchObject({ code: "TEMPLATE_SIDE_MISMATCH" });
  await expect(previewGeneral(agent, input())).rejects.toMatchObject({
    status: 403,
  });
});
it("previews both exact saved signatures without sending or creating outbox work", async () => {
  const before = sends;
  for (const [business, signature] of [
    ["hto", hto],
    ["weatherly", weatherly],
  ]) {
    const p = await previewGeneral(
      owner,
      input({ sendFromBusiness: business }),
    );
    expect(expandSignatureBlocks(p.previewHtml)).toContain(signature);
  }
  expect(sends).toBe(before);
  await expect(
    previewGeneral(owner, input({ body: "{{tc_signature}}" })),
  ).rejects.toMatchObject({ code: "GENERAL_FIELD_NOT_ALLOWED" });
  expect(
    await prisma.outboxJob.count({
      where: {
        topic: generalSendTopic,
        payload: { path: ["ownerId"], equals: owner.id },
      },
    }),
  ).toBe(0);
});
it("requires explicit Send confirmation and configured outbound access, checks sender aliases, and never duplicates a dispatch", async () => {
  const d = await draft({ sendFromBusiness: "hto" });
  await expect(
    queueGeneral(service, owner, d.id, {
      revision: d.revision,
      confirmed: false,
    }),
  ).rejects.toThrow();
  const disabled = createCommunicationsService({
    config: { ...service.config, outboundEnabled: false },
    provider,
  });
  await expect(
    queueGeneral(disabled, owner, d.id, {
      revision: d.revision,
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "OUTBOUND_DISABLED" });
  aliases = false;
  await expect(
    queueGeneral(service, owner, d.id, {
      revision: d.revision,
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "SENDER_NOT_VERIFIED" });
  aliases = true;
  await queueGeneral(service, owner, d.id, {
    revision: d.revision,
    confirmed: true,
  });
  await queueGeneral(service, owner, d.id, {
    revision: d.revision,
    confirmed: true,
  });
  expect(
    await prisma.outboxJob.count({
      where: { idempotencyKey: "general-email:" + d.id },
    }),
  ).toBe(1);
  const before = sends;
  await sendGeneralJob(service, { id: d.id, ownerId: owner.id });
  await sendGeneralJob(service, { id: d.id, ownerId: owner.id });
  expect(sends).toBe(before + 1);
  expect(rawMime.at(-1)).toContain("office@hometeamohio.com");
  expect(
    (await prisma.generalEmail.findUniqueOrThrow({ where: { id: d.id } }))
      .status,
  ).toBe("sent");
  expect(
    await prisma.emailMessage.findFirst({
      where: { providerMessageId: prefix + "-" + sends },
    }),
  ).toMatchObject({
    direction: "outbound",
    details: expect.objectContaining({ general: true }),
  });
});
it("creates one private weekly occurrence under concurrent ticks, carries overdue items and never emails a reminder", async () => {
  const r = await saveRecurring(
    owner,
    {
      name: prefix + " weekly",
      weekday: 1,
      localTime: "09:00",
      templateId: null,
      enabled: true,
    },
    undefined,
    new Date("2026-12-07T11:00:00Z"),
  );
  ids.push(r.id);
  const before = sends;
  await materializeRecurringTodos(owner.id, new Date("2026-12-07T13:59:00Z"));
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    0,
  );
  await Promise.all([
    materializeRecurringTodos(owner.id, new Date("2026-12-07T14:00:00Z")),
    materializeRecurringTodos(owner.id, new Date("2026-12-07T14:00:00Z")),
  ]);
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    1,
  );
  await materializeRecurringTodos(owner.id, new Date("2026-12-14T14:00:00Z"));
  expect(
    await prisma.privateTodo.count({
      where: { recurringId: r.id, completedAt: null },
    }),
  ).toBe(2);
  expect(sends).toBe(before);
  await expect(listRecurring(agent)).rejects.toMatchObject({ status: 403 });
});
it("applies day/time edits next week and respects off/delete and owner isolation", async () => {
  let r = await saveRecurring(
    owner,
    {
      name: prefix + " schedule",
      weekday: 1,
      localTime: "09:00",
      templateId: null,
      enabled: true,
    },
    undefined,
    new Date("2026-12-07T11:00:00Z"),
  );
  await materializeRecurringTodos(owner.id, new Date("2026-12-07T14:00:00Z"));
  r = await saveRecurring(
    owner,
    {
      name: r.name,
      weekday: 3,
      localTime: "10:00",
      templateId: null,
      enabled: true,
      expectedRevision: r.revision,
    },
    r.id,
    new Date("2026-12-09T13:00:00Z"),
  );
  expect(r.effectiveWeek).toBe("2026-12-14");
  await materializeRecurringTodos(owner.id, new Date("2026-12-14T14:00:00Z"));
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    1,
  );
  await materializeRecurringTodos(owner.id, new Date("2026-12-16T15:00:00Z"));
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    2,
  );
  const current = await prisma.recurringTodo.findUniqueOrThrow({
    where: { id: r.id },
  });
  await saveRecurring(
    owner,
    {
      name: current.name,
      weekday: current.weekday,
      localTime: current.localTime,
      templateId: null,
      enabled: false,
      expectedRevision: current.revision,
    },
    current.id,
    new Date("2026-12-16T16:00:00Z"),
  );
  await materializeRecurringTodos(owner.id, new Date("2026-12-23T16:00:00Z"));
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    2,
  );
  const off = await prisma.recurringTodo.findUniqueOrThrow({
    where: { id: r.id },
  });
  await expect(
    deleteRecurring(agent, r.id, { expectedRevision: off.revision }),
  ).rejects.toMatchObject({ status: 403 });
  await deleteRecurring(owner, r.id, { expectedRevision: off.revision });
  expect(await prisma.privateTodo.count({ where: { recurringId: r.id } })).toBe(
    0,
  );
});
it("checks off only the linked occurrence after confirmed delivery, while manual completion clears it too", async () => {
  const t = await template();
  const r = await saveRecurring(
    owner,
    {
      name: prefix + " email task",
      weekday: 1,
      localTime: "09:00",
      templateId: t.id,
      enabled: true,
    },
    undefined,
    new Date("2026-12-07T11:00:00Z"),
  );
  await materializeRecurringTodos(owner.id, new Date("2026-12-07T14:00:00Z"));
  const todo = await prisma.privateTodo.findFirstOrThrow({
    where: { recurringId: r.id },
  });
  const d = await draft({ templateId: t.id, todoId: todo.id });
  await queueGeneral(service, owner, d.id, {
    revision: d.revision,
    confirmed: true,
  });
  expect(
    (await prisma.privateTodo.findUniqueOrThrow({ where: { id: todo.id } }))
      .completedAt,
  ).toBeNull();
  await sendGeneralJob(service, { id: d.id, ownerId: owner.id });
  expect(
    (await prisma.privateTodo.findUniqueOrThrow({ where: { id: todo.id } }))
      .completedAt,
  ).not.toBeNull();
  await materializeRecurringTodos(owner.id, new Date("2026-12-14T14:00:00Z"));
  const next = await prisma.privateTodo.findFirstOrThrow({
    where: { recurringId: r.id, completedAt: null },
  });
  await setPrivateTodoCompletion(owner, next.id, {
    expectedRevision: next.revision,
    completed: true,
  });
  expect(
    (await listPrivateTodos(owner, { view: "open" })).items.some(
      (i) => i.id === next.id,
    ),
  ).toBe(false);
});
it("does not blindly retry an uncertain provider send or complete its weekly task", async () => {
  const d = await draft();
  await queueGeneral(service, owner, d.id, {
    revision: d.revision,
    confirmed: true,
  });
  fail = true;
  const before = sends;
  await expect(
    sendGeneralJob(service, { id: d.id, ownerId: owner.id }),
  ).rejects.toThrow();
  fail = false;
  await sendGeneralJob(service, { id: d.id, ownerId: owner.id });
  expect(sends).toBe(before + 1);
  expect(
    (await prisma.generalEmail.findUniqueOrThrow({ where: { id: d.id } }))
      .status,
  ).toBe("delivery_unknown");
});

it("does not invalidate normal transaction Gmail access when alternate-sender permission is absent", async () => {
  const d = await draft({ sendFromBusiness: "hto" });
  await prisma.integrationConnection.update({
    where: { provider_ownerId: { provider: "gmail", ownerId: owner.id } },
    data: { scopes: GMAIL_SCOPES },
  });
  await expect(
    queueGeneral(service, owner, d.id, {
      revision: d.revision,
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "SENDER_NOT_VERIFIED" });
  expect(
    (
      await prisma.integrationConnection.findUniqueOrThrow({
        where: { provider_ownerId: { provider: "gmail", ownerId: owner.id } },
      })
    ).status,
  ).toBe("connected");
  await prisma.integrationConnection.update({
    where: { provider_ownerId: { provider: "gmail", ownerId: owner.id } },
    data: { scopes },
  });
});

it("requires a refreshed approval if the saved signature changed after composition", async () => {
  const d = await draft();
  await prisma.mergeFieldSettings.update({
    where: { ownerId: owner.id },
    data: { signature: "<p>Changed synthetic signature</p>" },
  });
  await expect(
    queueGeneral(service, owner, d.id, {
      revision: d.revision,
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "GENERAL_PREVIEW_CHANGED" });
  expect(
    (await prisma.generalEmail.findUniqueOrThrow({ where: { id: d.id } }))
      .status,
  ).toBe("draft");
  await prisma.mergeFieldSettings.update({
    where: { ownerId: owner.id },
    data: { signature: weatherly },
  });
});

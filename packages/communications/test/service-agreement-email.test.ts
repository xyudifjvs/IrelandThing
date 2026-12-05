import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "@weatherly/db";
import { createInquiry } from "../../onboarding/src/inquiries";
import { createCommunicationsService } from "../src/service";
import {
  agreementRequests,
  queueWaitingAgreements,
  sendQueuedServiceAgreement,
} from "../src/service-agreement-email";
import {
  renderServiceAgreementEmail,
  serviceAgreementSubject,
} from "../src/service-agreement-template";
import { saveMergeSettings } from "../src/field-sources";
afterEach(() => vi.unstubAllEnvs());
it("matches the agreement copy, keeps saved signature markup, escapes fields, and disables an unconfigured button", () => {
  const signature = readFileSync(
    new URL("./fixtures/weatherly-signature.html", import.meta.url),
    "utf8",
  );
  const m = renderServiceAgreementEmail({
    name: "<Dana> Agent",
    link: "https://example.test/sign?a=1&b=2",
    signatureHtml: signature,
  });
  expect(m.html).toContain("Hi &lt;Dana&gt;,");
  expect(m.html).toContain(signature);
  expect(m.html).toContain(
    'data-merge-field="service_agreement_link" href="https://example.test/sign?a=1&amp;b=2"',
  );
  expect(m.text).toContain("While the Agent Portal is a great tool");
  expect(m.text).toContain("I look forward to working with you!");
  expect(
    renderServiceAgreementEmail({ name: "Dana", link: "" }).html,
  ).not.toContain('href="');
  expect(serviceAgreementSubject).toBe(
    "Your Weatherly Transaction Co. service agreement",
  );
});
it("preserves inquiry capture, gates blank links, queues once by explicit action, reads the latest signature and blocks portal roles", async () => {
  vi.stubEnv(
    "CREDENTIAL_ENCRYPTION_KEY",
    Buffer.alloc(32, 19).toString("base64"),
  );
  vi.stubEnv("OUTBOUND_EMAIL_ENABLED", "true");
  vi.stubEnv("RESEND_API_KEY", "synthetic-only");
  vi.stubEnv("SYSTEM_EMAIL_FROM", "Ireland <ireland@weatherlytc.com>");
  const id = `agreement-${randomUUID()}`,
    actor = {
      id,
      role: "coordinator" as const,
      email: "ireland@weatherlytc.com",
      name: "Synthetic Coordinator",
      sessionId: "synthetic",
    };
  await prisma.user.create({
    data: {
      id,
      name: "Synthetic Coordinator",
      email: actor.email,
      role: actor.role,
    },
  });
  const captured: Record<string, unknown>[] = [];
  const service = createCommunicationsService({
    config: {
      enabled: false,
      outboundEnabled: true,
      resendApiKey: "synthetic-only",
      systemFrom: "Ireland <ireland@weatherlytc.com>",
    },
    fetch: async (_url, init) => {
      captured.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "fake-only" }), { status: 200 });
    },
  });
  const inputs = Array.from({ length: 5 }, (_, i) => ({
    requestId: randomUUID(),
    name: "Dana Agent",
    email: `${id}-${i}@example.test`,
    kind: "information",
    payload: {
      requestType: "service_agreement",
      brokerage: "Howard Hanna Real Estate Services",
      team: "Synthetic Team",
      officeAddress: "123 Test Street",
    },
  }));
  const ids: string[] = [];
  try {
    for (const input of inputs) ids.push((await createInquiry(input)).id);
    expect((await createInquiry(inputs[0])).id).toBe(ids[0]);
    expect(
      await prisma.outboxJob.count({
        where: { topic: "service.agreement.email" },
      }),
    ).toBe(0);
    const before = await agreementRequests(actor);
    expect(before.requests.every((r) => r.state === "waiting_link")).toBe(true);
    await expect(
      queueWaitingAgreements(actor, { expectedSettingsRevision: null }),
    ).rejects.toMatchObject({ code: "AGREEMENT_LINK_REQUIRED" });
    await sendQueuedServiceAgreement(service, { inquiryId: ids[0] });
    expect(captured).toHaveLength(0);
    for (const role of ["agent", "client"] as const) {
      await expect(agreementRequests({ ...actor, role })).rejects.toMatchObject(
        { status: 403 },
      );
      await expect(
        queueWaitingAgreements(
          { ...actor, role },
          { expectedSettingsRevision: null },
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
    const inquiry = await prisma.inquiry.findUniqueOrThrow({
      where: { id: ids[0] },
      include: { rosterAgent: true },
    });
    expect(inquiry.rosterAgent).toMatchObject({
      team: "Synthetic Team",
      officeAddress: "123 Test Street",
      name: "Dana Agent",
    });
    const settings = await saveMergeSettings(actor, {
      name: "Ireland",
      signature: "<p>Original signature</p>",
      signatureFormat: "html",
      serviceAgreementLink: "https://example.test/service-agreement",
      reviewLink: "",
      expectedRevision: null,
    });
    expect(
      await prisma.outboxJob.count({
        where: { topic: "service.agreement.email" },
      }),
    ).toBe(0);
    expect(
      (await agreementRequests(actor)).requests.every(
        (r) => r.state === "ready",
      ),
    ).toBe(true);
    expect(
      await queueWaitingAgreements(actor, {
        expectedSettingsRevision: settings.revision,
        requestIds: [ids[0]],
      }),
    ).toEqual({ queued: 1 });
    expect(
      await queueWaitingAgreements(actor, {
        expectedSettingsRevision: settings.revision,
        requestIds: [ids[0]],
      }),
    ).toEqual({ queued: 0 });
    await prisma.mergeFieldSettings.update({
      where: { ownerId: id },
      data: { signature: "<p>Latest saved signature</p>" },
    });
    await sendQueuedServiceAgreement(service, { inquiryId: ids[0] });
    await sendQueuedServiceAgreement(service, { inquiryId: ids[0] });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      from: "Ireland at Weatherly <ireland@weatherlytc.com>",
      subject: serviceAgreementSubject,
    });
    expect(captured[0].html).toContain("<p>Latest saved signature</p>");
    expect(captured[0].html).toContain(
      'href="https://example.test/service-agreement"',
    );
    // A newly submitted request may autoqueue only after configuration is complete.
    const fresh = await createInquiry({
      ...inputs[0],
      requestId: randomUUID(),
    });
    ids.push(fresh.id);
    expect(
      (
        await prisma.serviceAgreementEmail.findUniqueOrThrow({
          where: { inquiryId: fresh.id },
        })
      ).state,
    ).toBe("queued");
    // A removed link blocks a queued message at worker time too.
    await prisma.mergeFieldSettings.update({
      where: { ownerId: id },
      data: { serviceAgreementLink: "" },
    });
    await sendQueuedServiceAgreement(service, { inquiryId: fresh.id });
    expect(captured).toHaveLength(1);
    // HTO agents never need an agreement email.
    const hto = await prisma.inquiry.findUniqueOrThrow({
      where: { id: ids[1] },
    });
    await prisma.rosterAgent.update({
      where: { id: hto.rosterAgentId! },
      data: { business: "hto" },
    });
    await sendQueuedServiceAgreement(service, { inquiryId: ids[1] });
    expect(captured).toHaveLength(1);
    expect(
      (await agreementRequests(actor)).requests.find(
        (r) => r.inquiryId === ids[1],
      )?.state,
    ).toBe("not_required");
    // Provider retries reuse the identical message and stable idempotency key.
    await prisma.mergeFieldSettings.update({
      where: { ownerId: id },
      data: { serviceAgreementLink: "https://example.test/service-agreement" },
    });
    await queueWaitingAgreements(actor, {
      expectedSettingsRevision: settings.revision,
      requestIds: [ids[2], ids[3]],
    });
    const attempts: { body: string; key: string | null }[] = [];
    let fail = true;
    const retryService = createCommunicationsService({
      config: service.config,
      fetch: async (_url, init) => {
        attempts.push({
          body: String(init?.body),
          key: new Headers(init?.headers).get("Idempotency-Key"),
        });
        return new Response(JSON.stringify({ id: "fake-retry" }), {
          status: fail ? 500 : 200,
        });
      },
    });
    await expect(
      sendQueuedServiceAgreement(retryService, { inquiryId: ids[2] }),
    ).rejects.toMatchObject({ code: "SYSTEM_EMAIL_FAILED" });
    await prisma.mergeFieldSettings.update({
      where: { ownerId: id },
      data: { signature: "<p>Edited after first attempt</p>" },
    });
    fail = false;
    await sendQueuedServiceAgreement(retryService, { inquiryId: ids[2] });
    expect(attempts[1]).toEqual(attempts[0]);
    fail = true;
    await expect(
      sendQueuedServiceAgreement(retryService, { inquiryId: ids[3] }),
    ).rejects.toMatchObject({ code: "SYSTEM_EMAIL_FAILED" });
    await prisma.serviceAgreementEmail.update({
      where: { inquiryId: ids[3] },
      data: { attemptedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    });
    const attemptCount = attempts.length;
    await sendQueuedServiceAgreement(retryService, { inquiryId: ids[3] });
    expect(attempts).toHaveLength(attemptCount);
    expect(
      (await agreementRequests(actor)).requests.find(
        (r) => r.inquiryId === ids[3],
      )?.state,
    ).toBe("needs_review");
    expect(JSON.stringify(await agreementRequests(actor))).not.toContain(
      "encryptedSnapshot",
    );
  } finally {
    await prisma.outboxJob.deleteMany({
      where: {
        idempotencyKey: { in: ids.map((x) => `service-agreement:${x}`) },
      },
    });
    const rows = await prisma.inquiry.findMany({
      where: { id: { in: ids } },
      select: { rosterAgentId: true },
    });
    await prisma.inquiry.deleteMany({ where: { id: { in: ids } } });
    await prisma.rosterAgent.deleteMany({
      where: {
        id: {
          in: rows.flatMap((x) => (x.rosterAgentId ? [x.rosterAgentId] : [])),
        },
      },
    });
    await prisma.auditEvent.deleteMany({ where: { actorId: id } });
    await prisma.mergeFieldSettings.deleteMany({ where: { ownerId: id } });
    await prisma.user.delete({ where: { id } });
  }
});

it("backfills only pending agreement requests without creating delivery jobs or changing existing settings", async () => {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const schema = "agreement_migration_" + randomUUID().replaceAll("-", "");
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(
      `CREATE TABLE "MergeFieldSettings" ("ownerId" TEXT PRIMARY KEY, signature TEXT); INSERT INTO "MergeFieldSettings" VALUES ('owner','saved-signature'); CREATE TABLE "User" (id TEXT, email TEXT, role TEXT); INSERT INTO "User" VALUES ('owner','Ireland@weatherlytc.com','coordinator'); CREATE TABLE "RosterAgent" (id TEXT, business TEXT, "archivedAt" TIMESTAMP); INSERT INTO "RosterAgent" VALUES ('w','weatherly',NULL),('h','hto',NULL),('a','weatherly',CURRENT_TIMESTAMP); CREATE TABLE "Inquiry" (id TEXT PRIMARY KEY, payload JSONB, status TEXT, "rosterAgentId" TEXT); INSERT INTO "Inquiry" VALUES ('pending','{"requestType":"service_agreement"}','new','w'),('hto','{"requestType":"service_agreement"}','new','h'),('closed','{"requestType":"service_agreement"}','closed','w'),('sent','{"requestType":"service_agreement"}','agreement_sent','w'),('archived','{"requestType":"service_agreement"}','new','a'),('contact','{}','new','w'); CREATE TABLE "OutboxJob" (id TEXT);`,
    );
    await client.query(
      readFileSync(
        "packages/db/prisma/migrations/20261205030000_service_agreement_email/migration.sql",
        "utf8",
      ),
    );
    expect(
      (
        await client.query(
          'SELECT "inquiryId", "ownerId", state FROM "ServiceAgreementEmail" ORDER BY "inquiryId"',
        )
      ).rows,
    ).toEqual([
      { inquiryId: "hto", ownerId: "owner", state: "not_required" },
      { inquiryId: "pending", ownerId: "owner", state: "waiting" },
    ]);
    expect((await client.query('SELECT * FROM "OutboxJob"')).rows).toHaveLength(
      0,
    );
    expect(
      (await client.query('SELECT * FROM "MergeFieldSettings"')).rows[0],
    ).toMatchObject({ signature: "saved-signature", serviceAgreementLink: "" });
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});

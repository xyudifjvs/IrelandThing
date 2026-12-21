import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import express from "express";
import request from "supertest";
import { prisma } from "@weatherly/db";
import {
  authHandler,
  createAuth,
  createIdentityRouter,
  getAgentMembership,
  sessionMiddleware,
} from "@weatherly/identity";
import type { Principal } from "@weatherly/platform";
import { createInquiry, createOnboardingRouter } from "../src";
import { processCalendlyDelivery } from "../src/calendly";
import { nextRosterAction } from "../../../apps/web/app/(workspace)/workspace/_features/roster/model";

const key = randomUUID();
const password = "Synthetic-Roster-2026!";
const email = (label: string) => `c08-${label}-${key}@example.test`;
const owner: Principal = {
  id: `coordinator-${key}`,
  email: email("owner"),
  name: "Synthetic coordinator",
  role: "coordinator",
  sessionId: "fixture",
};
const rows: { rosterId?: string; fileIds: string[] } = { fileIds: [] };
const queue: { id: string; email: string }[] = [];
const coordinator = express();
const authenticated = express();

function errors(
  error: Error & { status?: number; code?: string },
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
) {
  res
    .status(error.status || 400)
    .json({ code: error.code, message: error.message });
}

beforeAll(async () => {
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-identity-roster-secret-only");
  vi.stubEnv("BETTER_AUTH_URL", "http://localhost:4000");
  vi.stubEnv("WEB_ORIGIN", "http://localhost:3000");
  const auth = createAuth();
  await prisma.user.create({
    data: {
      id: owner.id,
      name: owner.name,
      email: owner.email,
      role: owner.role,
      emailVerified: true,
    },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: owner.id,
      userId: owner.id,
      providerId: "credential",
      password: await hashPassword(password),
    },
  });
  coordinator.use(express.json());
  coordinator.use((req, _res, next) => {
    req.principal = owner;
    next();
  });
  coordinator.use("/onboarding", createOnboardingRouter());
  coordinator.use(
    "/identity",
    createIdentityRouter(auth, {
      queueAgentInvitation: async (_tx, invite) => {
        queue.push({ id: invite.id, email: invite.email });
        return true;
      },
    }),
  );
  coordinator.use(errors);
  authenticated.all("/api/auth/*splat", authHandler(auth));
  authenticated.use(express.json());
  authenticated.use(sessionMiddleware(auth));
  authenticated.get("/api/v1/private", (_req, res) => res.json({ ok: true }));
  authenticated.use("/api/v1/onboarding", createOnboardingRouter());
  authenticated.use("/api/v1", createIdentityRouter(auth));
  authenticated.use(errors);
});

afterAll(async () => {
  await prisma.schedulingDelivery.deleteMany({
    where: { inviteeUri: { contains: key } },
  });
  await prisma.schedulingBooking.deleteMany({
    where: { email: email("lead") },
  });
  await prisma.inquiry.deleteMany({ where: { email: { contains: key } } });
  await prisma.invitation.deleteMany({ where: { invitedById: owner.id } });
  await prisma.matter.deleteMany({ where: { id: { in: rows.fileIds } } });
  const documents = await prisma.document.findMany({
    where: { createdById: owner.id },
    select: { id: true },
  });
  await prisma.agreement.deleteMany({
    where: { documentId: { in: documents.map(({ id }) => id) } },
  });
  await prisma.document.deleteMany({ where: { createdById: owner.id } });
  await prisma.auditEvent.deleteMany({ where: { actorId: owner.id } });
  await prisma.rosterAgent.deleteMany({
    where: {
      OR: [{ email: { contains: key } }, { id: rows.rosterId ?? "none" }],
    },
  });
  await prisma.user.deleteMany({ where: { email: { contains: key } } });
  vi.unstubAllEnvs();
});

it("binds only the invited Weatherly account, preserves file history, and requires approval", async () => {
  const agentEmail = email("weatherly-invite");
  await request(coordinator).post("/onboarding/roster").send({ name: "Retired roster type", email: agentEmail, business: "hto" }).expect(400);
  const created = await request(coordinator)
    .post("/onboarding/roster")
    .send({
      name: "Synthetic Weatherly",
      email: agentEmail,
      business: "weatherly",
    })
    .expect(201);
  rows.rosterId = created.body.id;
  const uninvited = await request(coordinator).get(`/onboarding/roster/${created.body.id}`).expect(200);
  expect(uninvited.body.phase).toBe("inquiry");
  const invitation = {
    email: agentEmail,
    role: "agent",
    rosterAgentId: created.body.id,
  };
  await request(coordinator)
    .post("/identity/invitations")
    .send({ ...invitation, email: email("forged") })
    .expect(422);
  await request(coordinator).post("/identity/invitations").send(invitation).expect(422);
  const first = await request(coordinator)
    .post("/identity/invitations")
    .send({ ...invitation, personalTest: { ownEmailConfirmed: true } })
    .expect(201);
  // Reopening the panel reloads this persisted record, not the send button's local state.
  for (let reopen = 0; reopen < 2; reopen++) {
    const reopened = await request(coordinator).get(`/onboarding/roster/${created.body.id}`).expect(200);
    expect(reopened.body.phase).toBe("invited");
    expect(reopened.body.invitation.createdAt).toBeTruthy();
    expect(reopened.body.agreementHistory).toEqual([]);
    expect(nextRosterAction(reopened.body)?.label).toBe("Resend invite");
  }
  const second = await request(coordinator)
    .post("/identity/invitations")
    .send(invitation)
    .expect(201);
  expect(second.body.delivery).toBe("queued");
  expect(queue.map((event) => event.email)).toEqual([agentEmail, agentEmail]);
  const accept = (token: string) =>
    request(coordinator).post("/identity/invitations/register").send({
      token,
      name: "Synthetic HTO",
      password,
    });
  await accept(first.body.acceptanceToken).expect(400);
  const claims = await Promise.all([
    accept(second.body.acceptanceToken),
    accept(second.body.acceptanceToken),
  ]);
  expect(claims.map((response) => response.status).sort()).toEqual([201, 400]);
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: agentEmail },
  });
  expect(await getAgentMembership(user.id)).toEqual({
    business: "weatherly",
    rosterAgentId: created.body.id,
  });
  expect(await prisma.account.count({ where: { userId: user.id } })).toBe(1);
  const active = await request(coordinator).get(`/onboarding/roster/${created.body.id}`).expect(200);
  expect(active.body.phase).toBe("active");
  expect(active.body.phaseOn).toBeTruthy();
  expect(nextRosterAction(active.body)).toBeNull();

  const signedIn = await request(authenticated)
    .post("/api/auth/sign-in/email")
    .send({ email: agentEmail, password })
    .expect(200);
  const cookie = signedIn.headers["set-cookie"];
  const metadata = await request(authenticated)
    .get("/api/v1/session")
    .set("Cookie", cookie)
    .expect(200);
  expect(metadata.body.user.business).toBe("weatherly");
  expect(metadata.body.user.twoFactorEnabled).toBe(false);
  await request(authenticated)
    .get("/api/v1/private")
    .set("Cookie", cookie)
    .expect(200);
  await request(authenticated)
    .get("/api/v1/onboarding/roster")
    .set("Cookie", cookie)
    .expect(403);
  await request(authenticated)
    .get("/api/v1/onboarding/agreements")
    .set("Cookie", cookie)
    .expect(403);
  await request(authenticated)
    .patch("/api/v1/profile")
    .set("Cookie", cookie)
    .send({ phone: "555-0101" })
    .expect(200);
  const agent = await prisma.rosterAgent.findUniqueOrThrow({
    where: { id: created.body.id },
  });
  expect(agent.phone).toBe("555-0101");
  const rosterValues = { name: "Shared roster name", phone: "555-0102", brokerage: "Shared brokerage", team: "Roster team", officeAddress: "123 Roster Office" };
  await request(coordinator).patch(`/onboarding/roster/${agent.id}`).send({ ...rosterValues, expectedRevision: agent.revision }).expect(200);
  const profile = await request(authenticated).get("/api/v1/profile").set("Cookie", cookie).expect(200);
  expect(profile.body).toMatchObject(rosterValues);
  const profileValues = { name: "Shared profile name", phone: "555-0103", brokerage: "Updated brokerage", team: "Profile team", officeAddress: "456 Profile Office" };
  await request(authenticated).patch("/api/v1/profile").set("Cookie", cookie).send(profileValues).expect(200);
  expect(await prisma.rosterAgent.findUniqueOrThrow({ where: { id: agent.id } })).toMatchObject(profileValues);
  expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ name: profileValues.name, brokerage: profileValues.brokerage });
  const note = await request(coordinator).post(`/onboarding/roster/${agent.id}/notes`).send({ body: "Private synthetic coordinator context" }).expect(201);
  for (const method of ["get", "post", "patch", "delete"] as const) {
    const path = `/api/v1/onboarding/roster/${agent.id}/notes${["patch", "delete"].includes(method) ? `/${note.body.id}` : ""}`;
    await request(authenticated)[method](path).set("Cookie", cookie).send({ body: "Unauthorized", expectedRevision: 1 }).expect(403);
  }
  for (const path of ["/api/v1/profile", "/api/v1/session"]) {
    const visible = await request(authenticated).get(path).set("Cookie", cookie).expect(200);
    expect(JSON.stringify(visible.body)).not.toContain("Private synthetic coordinator context");
    expect(JSON.stringify(visible.body)).not.toContain(note.body.id);
  }

  const roster = await request(coordinator)
    .get(`/onboarding/roster/${agent.id}`)
    .expect(200);
  expect(roster.body.phase).toBe("active");
  const file = await prisma.matter.create({
    data: {
      title: "Synthetic file",
      propertyAddress: "12 Synthetic Way",
      side: "buyer",
      packageCode: "hto_included",
      business: "hto",
      agentId: user.id,
      agentRosterId: agent.id,
    },
  });
  rows.fileIds.push(file.id);
  await request(coordinator)
    .patch(`/onboarding/roster/${agent.id}`)
    .send({
      expectedRevision: roster.body.revision,
      business: "weatherly",
    })
    .expect(200);
  expect(await getAgentMembership(user.id)).toEqual({
    business: "weatherly",
    rosterAgentId: agent.id,
  });
  expect(
    (await prisma.matter.findUniqueOrThrow({ where: { id: file.id } }))
      .business,
  ).toBe("hto");
  await request(authenticated)
    .get("/api/v1/private")
    .set("Cookie", cookie)
    .expect(200);
});

it("retains a retired orphan invitation without reviving a roster entry", async () => {
  const retiredEmail = `retired-${key}@hometeamohio.com`;
  const invitation = await prisma.invitation.create({
    data: {
      email: retiredEmail,
      role: "agent",
      invitedById: owner.id,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  const roster = await request(coordinator).get("/onboarding/roster").expect(200);
  expect(roster.body.some((row: { email?: string }) => row.email === retiredEmail)).toBe(false);
  expect(await prisma.invitation.findUnique({ where: { id: invitation.id } }))
    .toMatchObject({ email: retiredEmail, rosterAgentId: null });
});

it("preserves distinct website and verified booking events under one email roster", async () => {
  const lead = email("lead");
  const signups = await Promise.all(
    ["Original inquiry", "Follow-up inquiry"].map((message) =>
      createInquiry({
        requestId: randomUUID(),
        name: "Synthetic lead",
        email: lead.toUpperCase(),
        kind: "contact",
        payload: { message },
      }),
    ),
  );
  const records = await prisma.inquiry.findMany({
    where: { id: { in: signups.map(({ id }) => id) } },
  });
  expect(records).toHaveLength(2);
  expect(new Set(records.map(({ rosterAgentId }) => rosterAgentId)).size).toBe(
    1,
  );
  expect(records[0].rosterAgentId).toBeTruthy();

  const type = `https://api.calendly.com/event_types/${key}`;
  const event = `https://api.calendly.com/scheduled_events/${key}`;
  const secret = "synthetic-calendly-fixture";
  vi.stubEnv(
    "CALENDLY_EVENT_URL",
    "https://calendly.com/synthetic/consultation",
  );
  vi.stubEnv("CALENDLY_EVENT_TYPE_URI", type);
  vi.stubEnv("CALENDLY_WEBHOOK_SIGNING_KEY", secret);
  const now = new Date();
  const payload = Buffer.from(
    JSON.stringify({
      event: "invitee.created",
      created_at: now.toISOString(),
      payload: {
        uri: event + "/invitees/" + key,
        event,
        name: "Verified lead",
        email: lead,
        status: "active",
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
        scheduled_event: {
          uri: event,
          event_type: type,
          start_time: now.toISOString(),
          end_time: new Date(now.getTime() + 1800000).toISOString(),
        },
      },
    }),
  );
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(payload)
    .digest("hex");
  const header = `t=${timestamp},v1=${signature}`;
  expect(await processCalendlyDelivery(payload, header)).toMatchObject({
    applied: true,
  });
  expect(await processCalendlyDelivery(payload, header)).toEqual({
    duplicate: true,
  });
  const booking = await prisma.schedulingBooking.findUniqueOrThrow({
    where: { inviteeUri: event + "/invitees/" + key },
  });
  expect(booking.rosterAgentId).toBe(records[0].rosterAgentId);
});

it("records actual signed versions and requires archive confirmation for an agreement-bearing signup", async () => {
  const roster = await request(coordinator)
    .post("/onboarding/roster")
    .send({
      name: "Synthetic Weatherly",
      email: email("weatherly"),
      business: "weatherly",
    })
    .expect(201);
  const invite = {
    email: email("weatherly"),
    role: "agent",
    rosterAgentId: roster.body.id,
  };
  await request(coordinator)
    .post("/identity/invitations")
    .send(invite)
    .expect(422);
  const sent = await request(coordinator)
    .post(`/onboarding/roster/${roster.body.id}/agreement-sent`)
    .send({ expectedRevision: roster.body.revision, sentOn: "2026-11-01" })
    .expect(200);
  const agreementDocument = await prisma.document.create({
    data: {
      name: "Synthetic agreement.pdf",
      mimeType: "application/pdf",
      visibility: "coordinator",
      category: "service_agreement",
      createdById: owner.id,
    },
  });
  const evidence = {
    rosterAgentId: roster.body.id,
    userId: invite.email,
    version: "2026-01",
    status: "approved",
    documentId: agreementDocument.id,
    signedOn: "2026-11-02",
    agreementRequestId: randomUUID(),
  };
  const recorded = await request(coordinator)
    .post("/onboarding/agreements")
    .send(evidence)
    .expect(201);
  const replayed = await request(coordinator)
    .post("/onboarding/agreements")
    .send(evidence)
    .expect(201);
  expect(replayed.body.id).toBe(recorded.body.id);
  const detail = await request(coordinator)
    .get(`/onboarding/roster/${roster.body.id}`)
    .expect(200);
  expect(detail.body).toMatchObject({
    phase: "agreement_signed",
    phaseOn: "2026-11-02",
  });
  await request(coordinator)
    .post(`/onboarding/roster/${roster.body.id}/archive`)
    .send({ expectedRevision: sent.body.revision })
    .expect(409);
  await request(coordinator)
    .post("/identity/invitations")
    .send(invite)
    .expect(201);
});

async function legacyAgreement(userId: string) {
  const document = await prisma.document.create({
    data: {
      name: "Synthetic legacy evidence.pdf",
      mimeType: "application/pdf",
      category: "service_agreement",
      visibility: "coordinator",
      createdById: owner.id,
    },
  });
  return (
    await request(coordinator)
      .post("/onboarding/agreements")
      .send({
        userId,
        documentId: document.id,
        version: "legacy-1",
        status: "approved",
      })
      .expect(201)
  ).body;
}

it("requires archive confirmation after an unlinked legacy account or inquiry has advanced", async () => {
  const legacyEmail = email("existing-agent");
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Existing Synthetic Agent",
      email: legacyEmail,
      role: "agent",
      emailVerified: true,
    },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      userId,
      providerId: "credential",
      accountId: userId,
      password: await hashPassword(password),
    },
  });
  await legacyAgreement(userId);
  const source = await createInquiry({
    email: legacyEmail.toUpperCase(),
    name: "Existing Synthetic Agent",
    kind: "contact",
    payload: {},
  });
  const receipt = await prisma.inquiry.findUniqueOrThrow({
    where: { id: source.id },
  });
  const row = await prisma.rosterAgent.findUniqueOrThrow({
    where: { id: receipt.rosterAgentId! },
  });
  expect(row.userId).toBeNull();
  const detail = await request(coordinator)
    .get(`/onboarding/roster/${row.id}`)
    .expect(200);
  expect(detail.body).toMatchObject({
    phase: "active",
    hasAccount: true,
    canArchive: true,
  });
  const denied = await request(coordinator)
    .post(`/onboarding/roster/${row.id}/archive`)
    .send({ expectedRevision: row.revision })
    .expect(409);
  expect(denied.body.code).toBe("ARCHIVE_CONFIRMATION_REQUIRED");
  expect(
    (await prisma.rosterAgent.findUniqueOrThrow({ where: { id: row.id } }))
      .archivedAt,
  ).toBeNull();
  const session = await request(authenticated)
    .post("/api/auth/sign-in/email")
    .send({ email: legacyEmail, password })
    .expect(200);
  await request(authenticated)
    .get("/api/v1/private")
    .set("Cookie", session.headers["set-cookie"])
    .expect(200);

  const legacySent = await createInquiry({
    email: email("legacy-sent"),
    name: "Sent Synthetic Agent",
    kind: "contact",
    payload: {},
  });
  const sentReceipt = await prisma.inquiry.findUniqueOrThrow({
    where: { id: legacySent.id },
  });
  const sentRow = await prisma.rosterAgent.findUniqueOrThrow({
    where: { id: sentReceipt.rosterAgentId! },
  });
  await request(coordinator)
    .patch(`/onboarding/inquiries/${sentReceipt.id}`)
    .send({ expectedRevision: sentReceipt.revision, status: "agreement_sent" })
    .expect(200);
  const sentDetail = await request(coordinator)
    .get(`/onboarding/roster/${sentRow.id}`)
    .expect(200);
  expect(sentDetail.body).toMatchObject({
    phase: "agreement_sent",
    canArchive: true,
  });
  await request(coordinator)
    .post(`/onboarding/roster/${sentRow.id}/archive`)
    .send({ expectedRevision: sentRow.revision })
    .expect(409);
});

it("materializes and invites a signed-agreement-only legacy signup without changing its evidence", async () => {
  const recipient = email("agreement-only");
  const agreement = await legacyAgreement(recipient.toUpperCase());
  const roster = await request(coordinator)
    .get("/onboarding/roster")
    .expect(200);
  const entry = roster.body.find(
    (row: { email: string }) => row.email === recipient,
  );
  expect(entry).toMatchObject({
    phase: "agreement_signed",
    canArchive: true,
    source: { kind: "agreement", id: agreement.id },
  });
  const detail = await request(coordinator)
    .get(`/onboarding/roster/${entry.id}`)
    .expect(200);
  expect(detail.body.agreementHistory[0]).toMatchObject({
    id: agreement.id,
    documentId: agreement.documentId,
  });
  const imported = await request(coordinator)
    .post("/onboarding/roster/import")
    .send(entry.source)
    .expect(200);
  const replayed = await request(coordinator)
    .post("/onboarding/roster/import")
    .send(entry.source)
    .expect(200);
  expect(replayed.body.id).toBe(imported.body.id);
  const linked = await prisma.agreement.findUniqueOrThrow({
    where: { id: agreement.id },
  });
  expect(linked).toMatchObject({
    documentId: agreement.documentId,
    userId: recipient.toUpperCase(),
    rosterAgentId: imported.body.id,
  });
  const invitation = await request(coordinator)
    .post("/identity/invitations")
    .send({ email: recipient, role: "agent", rosterAgentId: imported.body.id })
    .expect(201);
  await request(coordinator)
    .post("/identity/invitations/register")
    .send({
      token: invitation.body.acceptanceToken,
      name: "Synthetic Agreement Recipient",
      password,
    })
    .expect(201);
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: recipient },
  });
  expect(
    (await prisma.agreement.findUniqueOrThrow({ where: { id: agreement.id } }))
      .userId,
  ).toBe(user.id);
});

it.each(["import", "website inquiry"])(
  "preserves recorded invitation approval when resending after %s",
  async (source) => {
    const fromInquiry = source === "website inquiry";
    const recipient = email(fromInquiry ? "invite-inquiry" : "invite-import");
    const otherRecipient = email(
      fromInquiry ? "other-inquiry" : "other-import",
    );
    const session = await request(authenticated)
      .post("/api/auth/sign-in/email")
      .send({ email: owner.email, password })
      .expect(200);
    const cookie = session.headers["set-cookie"];
    expect(cookie).toBeDefined();
    const invite = (body: Record<string, unknown>) =>
      request(authenticated)
        .post("/api/v1/invitations")
        .set("Cookie", cookie)
        .send(body);
    const [original, other] = await Promise.all(
      ["Original synthetic invite file", "Other synthetic file"].map((title) =>
        prisma.matter.create({
          data: {
            title,
            propertyAddress: "Synthetic Only",
            packageCode: "essentials",
            side: "buyer",
          },
        }),
      ),
    );
    rows.fileIds.push(original.id, other.id);
    const approvalOverrideReason =
      "Synthetic approval previously recorded by the coordinator";
    const legacyInvite = (matterId: string) =>
      invite({
        email: recipient,
        role: "agent",
        approvalOverrideReason,
        matterId,
      }).expect(201);
    const separateFile = await legacyInvite(other.id);
    const sameFile = await legacyInvite(original.id);
    const first = await legacyInvite(original.id);
    const client = await invite({
      email: recipient,
      role: "client",
      matterId: other.id,
    }).expect(201);
    if (fromInquiry) {
      await prisma.invitation.update({
        where: { id: first.body.id },
        data: { email: recipient.toUpperCase() },
      });
      await createInquiry({
        name: "Synthetic Invite Recipient",
        email: recipient,
        kind: "contact",
        payload: {},
      });
    }
    const roster = await request(authenticated)
      .get("/api/v1/onboarding/roster")
      .set("Cookie", cookie)
      .expect(200);
    const entry = roster.body.find(
      (row: { email: string }) => row.email === recipient,
    );
    expect(entry).toMatchObject({
      phase: "invited",
      canArchive: true,
      invitation: { id: first.body.id },
      source: fromInquiry ? null : { kind: "invitation", id: first.body.id },
    });
    const rosterAgentId = fromInquiry
      ? entry.id
      : (
          await request(authenticated)
            .post("/api/v1/onboarding/roster/import")
            .set("Cookie", cookie)
            .send(entry.source)
            .expect(200)
        ).body.id;
    const separateBefore = await prisma.invitation.findUniqueOrThrow({
      where: { id: separateFile.body.id },
    });
    expect(separateBefore.rosterAgentId).toBe(
      fromInquiry ? null : rosterAgentId,
    );
    const otherRoster = await prisma.rosterAgent.create({
      data: {
        name: "Different roster recipient",
        email: otherRecipient,
        normalizedEmail: otherRecipient,
      },
    });
    const misdirectedInvites = await Promise.all(
      [
        { email: recipient, rosterAgentId: otherRoster.id },
        { email: otherRecipient, rosterAgentId },
      ].map((target) =>
        prisma.invitation.create({
          data: {
            ...target,
            role: "agent",
            matterId: other.id,
            tokenHash: randomUUID(),
            expiresAt: new Date(Date.now() + 3600000),
            invitedById: owner.id,
          },
        }),
      ),
    );
    const detail = await request(authenticated)
      .get(`/api/v1/onboarding/roster/${rosterAgentId}`)
      .set("Cookie", cookie)
      .expect(200);
    expect(detail.body.invitation.id).toBe(first.body.id);

    const resend = { email: recipient, role: "agent", rosterAgentId };
    await invite({ ...resend, matterId: other.id }).expect(422);
    await invite({ ...resend, email: otherRoster.email }).expect(422);
    await invite({ ...resend, role: "client" }).expect(422);
    const second = await invite(resend).expect(201);
    expect(second.body.id).not.toBe(first.body.id);
    const old = await prisma.invitation.findUniqueOrThrow({
      where: { id: first.body.id },
    });
    expect(old.rosterAgentId).toBe(fromInquiry ? null : rosterAgentId);
    expect(old.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    const duplicate = await prisma.invitation.findUniqueOrThrow({
      where: { id: sameFile.body.id },
    });
    expect(duplicate.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    const separateAfter = await prisma.invitation.findUniqueOrThrow({
      where: { id: separateFile.body.id },
    });
    expect(separateAfter.expiresAt).toEqual(separateBefore.expiresAt);
    const unrelatedActive = await prisma.invitation.count({
      where: {
        id: { in: [client.body.id, ...misdirectedInvites.map(({ id }) => id)] },
        expiresAt: { gt: new Date() },
      },
    });
    expect(unrelatedActive).toBe(3);
    const approval = await prisma.auditEvent.findFirstOrThrow({
      where: {
        entityType: "Invitation",
        entityId: second.body.id,
        action: "invitation.created",
      },
    });
    expect(approval.details).toMatchObject({
      approvalOverrideReason,
      priorInvitationId: first.body.id,
    });
    const resent = await prisma.invitation.findUniqueOrThrow({
      where: { id: second.body.id },
    });
    expect(resent).toMatchObject({ matterId: original.id, rosterAgentId });

    const register = (token: string) =>
      request(authenticated)
        .post("/api/v1/invitations/register")
        .send({ token, name: "Synthetic Invite Recipient", password });
    await register(first.body.acceptanceToken).expect(400);
    await register(second.body.acceptanceToken).expect(201);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: recipient },
    });
    expect(await getAgentMembership(user.id)).toMatchObject({ rosterAgentId });
    const files = () =>
      prisma.matterParticipant.findMany({
        where: { userId: user.id },
        orderBy: { matterId: "asc" },
        select: { matterId: true },
      });
    expect(await files()).toEqual([{ matterId: original.id }]);
    if (!fromInquiry) {
      const recipientSession = await request(authenticated)
        .post("/api/auth/sign-in/email")
        .send({ email: recipient, password })
        .expect(200);
      const recipientCookie = recipientSession.headers["set-cookie"];
      await request(authenticated)
        .post("/api/v1/invitations")
        .set("Cookie", recipientCookie)
        .send(resend)
        .expect(403);
      await request(authenticated)
        .post("/api/v1/invitations/accept")
        .set("Cookie", recipientCookie)
        .send({ token: separateFile.body.acceptanceToken })
        .expect(200);
      expect((await files()).map(({ matterId }) => matterId)).toEqual(
        [original.id, other.id].sort(),
      );
    }
  },
);

it("lists and restores the original archived contact without inviting, enrolling, or replacing its history", async () => {
  const address = email("restore");
  const inquiry = await createInquiry({ name: "Restore Synthetic Agent", email: address, kind: "contact", payload: { message: "Keep this inquiry history" } });
  const storedInquiry = await prisma.inquiry.findUniqueOrThrow({ where: { id: inquiry.id } });
  const original = await prisma.rosterAgent.findUniqueOrThrow({ where: { id: storedInquiry.rosterAgentId! } });
  await request(coordinator).post(`/onboarding/roster/${original.id}/archive`).send({ expectedRevision: original.revision }).expect(200);
  const archived = await prisma.rosterAgent.findUniqueOrThrow({ where: { id: original.id } });
  const active = await request(coordinator).get("/onboarding/roster").expect(200);
  expect(active.body.some((row: { id: string }) => row.id === original.id)).toBe(false);
  const hidden = await request(coordinator).get("/onboarding/roster/archived").expect(200);
  expect(hidden.body).toContainEqual(expect.objectContaining({ id: original.id, email: address, revision: archived.revision }));
  const duplicate = await request(coordinator).post("/onboarding/roster").send({ name: "Do not replace the existing name", email: address.toUpperCase(), business: "weatherly" }).expect(409);
  expect(duplicate.body.code).toBe("ROSTER_EMAIL_ARCHIVED");
  const accountsBefore = await prisma.user.count({ where: { email: address } });
  const queuedBefore = queue.length;
  const restored = await request(coordinator).post(`/onboarding/roster/${original.id}/restore`).send({ expectedRevision: archived.revision }).expect(200);
  expect(restored.body).toMatchObject({ id: original.id, name: original.name, email: address, userId: null, archivedAt: null, revision: archived.revision + 1 });
  expect(await prisma.rosterAgent.count({ where: { normalizedEmail: address } })).toBe(1);
  expect((await prisma.inquiry.findUniqueOrThrow({ where: { id: inquiry.id } })).rosterAgentId).toBe(original.id);
  expect(await prisma.user.count({ where: { email: address } })).toBe(accountsBefore);
  expect(await prisma.invitation.count({ where: { email: address } })).toBe(0);
  expect(queue.length).toBe(queuedBefore);
  expect(await prisma.auditEvent.count({ where: { entityId: original.id, action: "roster.agent_restored" } })).toBe(1);
  const detail = await request(coordinator).get(`/onboarding/roster/${original.id}`).expect(200);
  expect(detail.body).toMatchObject({ phase: "inquiry", hasAccount: false });
  expect(detail.body.inquiries).toContainEqual(expect.objectContaining({ id: inquiry.id }));
  const noLongerArchived = await request(coordinator).get("/onboarding/roster/archived").expect(200);
  expect(noLongerArchived.body.some((row: { id: string }) => row.id === original.id)).toBe(false);
  await request(coordinator).post(`/onboarding/roster/${original.id}/restore`).send({ expectedRevision: archived.revision }).expect(409);
  const stillDuplicate = await request(coordinator).post("/onboarding/roster").send({ name: "Duplicate", email: address, business: "weatherly" }).expect(409);
  expect(stillDuplicate.body.code).toBe("ROSTER_EMAIL_EXISTS");
});

it("rejects stale restore revisions and restricts archived contacts to the coordinator", async () => {
  const { listArchivedRoster } = await import("../src/roster-read");
  const { restoreRosterAgent } = await import("../src/roster-write");
  for (const role of ["agent", "client"] as const) {
    await expect(listArchivedRoster({ ...owner, role })).rejects.toMatchObject({ status: 403 });
    await expect(restoreRosterAgent({ ...owner, role }, "not-readable", { expectedRevision: 1 })).rejects.toMatchObject({ status: 403 });
  }
  const entry = await prisma.rosterAgent.create({ data: { name: "Archived revision fixture", email: email("restore-stale"), normalizedEmail: email("restore-stale"), business: "weatherly", archivedAt: new Date() } });
  await prisma.rosterAgent.update({ where: { id: entry.id }, data: { name: "New saved name", revision: { increment: 1 } } });
  await request(coordinator).post(`/onboarding/roster/${entry.id}/restore`).send({ expectedRevision: entry.revision }).expect(409);
  expect((await prisma.rosterAgent.findUniqueOrThrow({ where: { id: entry.id } })).archivedAt).not.toBeNull();
  const result = await request(coordinator).post(`/onboarding/roster/${entry.id}/restore`).send({ expectedRevision: entry.revision + 1 }).expect(200);
  expect(result.body.name).toBe("New saved name");
  const noAuth = express();
  noAuth.use(express.json());
  noAuth.use("/onboarding", createOnboardingRouter());
  noAuth.use(errors);
  await request(noAuth).get("/onboarding/roster/archived").expect(401);
  await request(noAuth).post(`/onboarding/roster/${entry.id}/restore`).send({ expectedRevision: result.body.revision }).expect(401);
});

function personalInvitationServer() {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => { req.principal = owner; next(); });
  server.use("/identity", createIdentityRouter(createAuth(), { queueAgentInvitation: async (_tx, invite) => { queue.push({ id: invite.id, email: invite.email }); return true; } }));
  server.use(errors);
  return server;
}

it("sends a labeled personal-test invitation and activates an unassigned agent without asserting a signed agreement", async () => {
  const testInvites = personalInvitationServer();
  const address = email("personal-test");
  const saved = await request(coordinator).post("/onboarding/roster").send({ name: "Personal test", email: address, business: "weatherly" }).expect(201);
  const invite = { email: address, role: "agent", rosterAgentId: saved.body.id };
  await request(testInvites).post("/identity/invitations").send(invite).expect(422);
  await request(testInvites).post("/identity/invitations").send({ ...invite, personalTest: { ownEmailConfirmed: false } }).expect(400);
  const first = await request(testInvites).post("/identity/invitations").send({ ...invite, personalTest: { ownEmailConfirmed: true } }).expect(201);
  expect(first.body).toMatchObject({ delivery: "queued", personalTest: true });
  expect(queue.at(-1)).toMatchObject({ email: address });
  const pending = await request(coordinator).get(`/onboarding/roster/${saved.body.id}`).expect(200);
  expect(pending.body).toMatchObject({ phase: "invited", personalTest: true, hasAccount: false, agreementOnFile: false, files: [] });
  const resent = await request(testInvites).post("/identity/invitations").send(invite).expect(201);
  expect(resent.body.personalTest).toBe(true);
  await request(testInvites).post("/identity/invitations/register").send({ token: first.body.acceptanceToken, name: "Test agent", password }).expect(400);
  await request(testInvites).post("/identity/invitations/register").send({ token: resent.body.acceptanceToken, name: "Test agent", password }).expect(201);
  const user = await prisma.user.findUniqueOrThrow({ where: { email: address } });
  expect(user.role).toBe("agent");
  expect(await prisma.agreement.count({ where: { OR: [{ rosterAgentId: saved.body.id }, { userId: user.id }, { userId: address }] } })).toBe(0);
  expect(await prisma.matter.count({ where: { OR: [{ agentRosterId: saved.body.id }, { agentId: user.id }, { participants: { some: { userId: user.id } } }] } })).toBe(0);
  expect(await prisma.auditEvent.findFirst({ where: { entityId: user.id, action: "agent.access_override" } })).toMatchObject({ details: { personalTest: true, invitationId: resent.body.id } });
  const active = await request(coordinator).get(`/onboarding/roster/${saved.body.id}`).expect(200);
  expect(active.body).toMatchObject({ phase: "active", personalTest: true, hasAccount: true, agreementOnFile: false, files: [] });
  const { hasAgentAgreementAccess } = await import("../../identity/src/agent-membership");
  expect(await hasAgentAgreementAccess(user.id)).toBe(true);
  expect(await getAgentMembership(user.id)).toMatchObject({ business: "weatherly", rosterAgentId: saved.body.id });
});

it("keeps personal-test invitations away from existing accounts, transaction assignments and client roles", async () => {
  const testInvites = personalInvitationServer();
  const address = email("test-scope");
  const saved = await request(coordinator).post("/onboarding/roster").send({ name: "Test scope", email: address, business: "weatherly" }).expect(201);
  const invite = { email: address, role: "agent", rosterAgentId: saved.body.id, personalTest: { ownEmailConfirmed: true } };
  await request(testInvites).post("/identity/invitations").send({ ...invite, role: "client" }).expect(422);
  await request(testInvites).post("/identity/invitations").send({ ...invite, matterId: "untrusted-file" }).expect(422);
  await request(testInvites).post("/identity/invitations").send({ ...invite, approvalOverrideReason: "Do not allow an arbitrary bypass" }).expect(422);
  const file = await prisma.matter.create({ data: { title: "Synthetic test guard", propertyAddress: "Synthetic lane", side: "buyer", packageCode: "essentials", agentRosterId: saved.body.id } });
  rows.fileIds.push(file.id);
  const denied = await request(testInvites).post("/identity/invitations").send(invite).expect(409);
  expect(denied.body.code).toBe("PERSONAL_TEST_HAS_FILES");
  await prisma.matter.update({ where: { id: file.id }, data: { agentRosterId: null } });
  const valid = await request(testInvites).post("/identity/invitations").send(invite).expect(201);
  await prisma.matter.update({ where: { id: file.id }, data: { agentRosterId: saved.body.id } });
  const drift = await request(testInvites).post("/identity/invitations/register").send({ token: valid.body.acceptanceToken, name: "Blocked before activation", password }).expect(409);
  expect(drift.body.code).toBe("PERSONAL_TEST_HAS_FILES");
  expect(await prisma.user.findUnique({ where: { email: address } })).toBeNull();
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: valid.body.id } })).acceptedAt).toBeNull();
  const coordinatorContact = await request(coordinator).post("/onboarding/roster").send({ name: "Coordinator must stay coordinator", email: owner.email, business: "weatherly" }).expect(201);
  await request(testInvites).post("/identity/invitations").send({ email: owner.email, role: "agent", rosterAgentId: coordinatorContact.body.id, personalTest: { ownEmailConfirmed: true } }).expect(422);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).role).toBe("coordinator");
  const other = express(); other.use(express.json()); other.use((req, _res, next) => { req.principal = { ...owner, role: "agent" }; next(); });
  other.use("/identity", createIdentityRouter(createAuth())); other.use(errors);
  await request(other).post("/identity/invitations").send(invite).expect(403);
});

it("archives an invited test contact, expires the link, cancels its email job, and restores the same record", async () => {
  const testInvites = personalInvitationServer();
  const address = email("archive-invited");
  const entry = await request(coordinator).post("/onboarding/roster").send({ name: "Future test cleanup", email: address, business: "weatherly" }).expect(201);
  const invite = await request(testInvites).post("/identity/invitations").send({ email: address, role: "agent", rosterAgentId: entry.body.id, personalTest: { ownEmailConfirmed: true } }).expect(201);
  const job = await prisma.outboxJob.create({ data: { topic: "agent.invitation.email", idempotencyKey: `system-invitation:${invite.body.id}`, payload: { invitationId: invite.body.id } } });
  const before = queue.length;
  const unconfirmed = await request(coordinator).post(`/onboarding/roster/${entry.body.id}/archive`).send({ expectedRevision: entry.body.revision }).expect(409);
  expect(unconfirmed.body.code).toBe("ARCHIVE_CONFIRMATION_REQUIRED");
  const archived = await request(coordinator).post(`/onboarding/roster/${entry.body.id}/archive`).send({ expectedRevision: entry.body.revision, confirmed: true }).expect(200);
  expect(archived.body).toMatchObject({ archived: true, portalAccessDisabled: false, cancelledInvitations: 1 });
  expect((await prisma.outboxJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe("cancelled");
  await request(testInvites).post("/identity/invitations/register").send({ token: invite.body.acceptanceToken, name: "Expired signup", password }).expect(400);
  expect(queue.length).toBe(before);
  const list = await request(coordinator).get("/onboarding/roster").expect(200);
  expect(list.body.some((row: { id: string }) => row.id === entry.body.id)).toBe(false);
  const stored = await prisma.rosterAgent.findUniqueOrThrow({ where: { id: entry.body.id } });
  await request(coordinator).post(`/onboarding/roster/${entry.body.id}/restore`).send({ expectedRevision: stored.revision }).expect(200);
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: invite.body.id } })).expiresAt.valueOf()).toBeLessThanOrEqual(Date.now());
  expect(await prisma.rosterAgent.count({ where: { normalizedEmail: address } })).toBe(1);
  await prisma.outboxJob.delete({ where: { id: job.id } });
});

it("archives an active agent while preserving files and agreements, and restores entry and access separately", async () => {
  const address = email("archive-active");
  const userId = randomUUID();
  await prisma.user.create({ data: { id: userId, name: "Active archive fixture", email: address, role: "agent", emailVerified: true } });
  await prisma.account.create({ data: { id: randomUUID(), userId, accountId: userId, providerId: "credential", password: await hashPassword(password) } });
  const agreement = await legacyAgreement(userId);
  const entry = await request(coordinator).post("/onboarding/roster").send({ name: "Active archive fixture", email: address, business: "weatherly" }).expect(201);
  const file = await prisma.matter.create({ data: { title: "Preserve this transaction", propertyAddress: "Synthetic history lane", side: "buyer", packageCode: "essentials", agentId: userId, agentRosterId: entry.body.id, tasks: { create: { title: "Keep completed step", status: "completed", visibility: "client" } } } });
  rows.fileIds.push(file.id);
  const signIn = () => request(authenticated).post("/api/auth/sign-in/email").set("x-weatherly-client-ip", "192.0.2.84").send({ email: address, password });
  const login = await signIn().expect(200);
  await request(authenticated).get("/api/v1/session").set("Cookie", login.headers["set-cookie"]).expect(200);
  const { createHash, randomBytes } = await import("node:crypto");
  const { getPublicChecklist } = await import("../../matters/src/checklist-sharing");
  const token = randomBytes(32).toString("base64url");
  await prisma.checklistShare.create({ data: { matterId: file.id, issuedById: userId, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3600000) } });
  expect((await getPublicChecklist(token)).matter.id).toBe(file.id);
  await request(coordinator).post(`/onboarding/roster/${entry.body.id}/archive`).send({ expectedRevision: entry.body.revision, confirmed: true }).expect(200);
  expect(await prisma.session.count({ where: { userId } })).toBe(0);
  const oldSession = await request(authenticated).get("/api/v1/session").set("Cookie", login.headers["set-cookie"]);
  expect([401, 403]).toContain(oldSession.status);
  await expect(getPublicChecklist(token)).rejects.toMatchObject({ status: 404 });
  const kept = await prisma.matter.findUniqueOrThrow({ where: { id: file.id }, include: { tasks: true } });
  expect(kept).toMatchObject({ title: file.title, agentId: userId, agentRosterId: entry.body.id, tasks: [expect.objectContaining({ status: "completed" })] });
  expect(await prisma.agreement.findUniqueOrThrow({ where: { id: agreement.id } })).toMatchObject({ documentId: agreement.documentId, status: "approved" });
  const list = await request(coordinator).get("/onboarding/roster").expect(200);
  expect(list.body.some((row: { email: string }) => row.email === address)).toBe(false);
  const stored = await prisma.rosterAgent.findUniqueOrThrow({ where: { id: entry.body.id } });
  await request(coordinator).post(`/onboarding/roster/${entry.body.id}/restore`).send({ expectedRevision: stored.revision }).expect(200);
  const detail = await request(coordinator).get(`/onboarding/roster/${entry.body.id}`).expect(200);
  expect(detail.body).toMatchObject({ phase: "access_revoked", portalUserId: userId, files: [expect.objectContaining({ id: file.id })] });
  const blockedLogin = await signIn().expect(200);
  await request(authenticated).get("/api/v1/session").set("Cookie", blockedLogin.headers["set-cookie"]).expect(403);
  await request(coordinator).post(`/identity/users/${userId}/access`).send({ enabled: true, reason: "Explicit restoration after reviewing the roster" }).expect(200);
  const restoredLogin = await signIn().expect(200);
  await request(authenticated).get("/api/v1/session").set("Cookie", restoredLogin.headers["set-cookie"]).expect(200);
});

it("prevents coordinator archival and rejects noncoordinator archive requests", async () => {
  const row = await prisma.rosterAgent.create({ data: { name: "Coordinator safety fixture", email: email("coordinator-safety"), normalizedEmail: email("coordinator-safety"), userId: owner.id, business: "weatherly" } });
  const denied = await request(coordinator).post(`/onboarding/roster/${row.id}/archive`).send({ expectedRevision: row.revision, confirmed: true }).expect(422);
  expect(denied.body.code).toBe("COORDINATOR_ARCHIVE_DENIED");
  expect((await prisma.rosterAgent.findUniqueOrThrow({ where: { id: row.id } })).archivedAt).toBeNull();
  const { archiveRosterAgent } = await import("../src/roster-write");
  for (const role of ["agent", "client"] as const) await expect(archiveRosterAgent({ ...owner, role }, row.id, { expectedRevision: row.revision, confirmed: true })).rejects.toMatchObject({ status: 403 });
});

import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import { createInquiry, createOnboardingRouter } from "../src";

const key = randomUUID();
const email = `shared-${key}@example.test`;
const owner: Principal = {
  id: `owner-${key}`,
  email: `owner-${email}`,
  name: "Synthetic coordinator",
  role: "coordinator",
  sessionId: "fixture",
};
function app(actor = owner) {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    req.principal = actor;
    next();
  });
  server.use(createOnboardingRouter());
  server.use(
    (
      error: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(error.status || 400).json({ message: error.message }),
  );
  return server;
}
afterAll(async () => {
  await prisma.inquiry.deleteMany({ where: { email } });
  await prisma.rosterAgent.deleteMany({ where: { normalizedEmail: email } });
});
it("captures all service-agreement fields for new and existing email, preserves blanks, and keeps replay idempotent", async () => {
  const first = {
    requestId: randomUUID(),
    name: "New agent",
    email: email.toUpperCase(),
    kind: "information",
    payload: {
      requestType: "service_agreement",
      brokerage: "Howard Hanna Real Estate Services",
      team: "First team",
      officeAddress: "100 First Office",
    },
  };
  const saved = await createInquiry(first);
  const initial = await prisma.rosterAgent.findUniqueOrThrow({
    where: { normalizedEmail: email },
  });
  expect(initial).toMatchObject({
    name: first.name,
    email,
    brokerage: first.payload.brokerage,
    team: first.payload.team,
    officeAddress: first.payload.officeAddress,
  });
  const detail = await request(app()).get(`/roster/${initial.id}`).expect(200);
  expect(detail.body).toMatchObject({
    phase: "inquiry",
    team: "First team",
    officeAddress: "100 First Office",
  });
  expect(detail.body.inquiries.map((i: { id: string }) => i.id)).toContain(
    saved.id,
  );
  const next = {
    ...first,
    requestId: randomUUID(),
    name: "Updated agent",
    email,
    payload: {
      ...first.payload,
      brokerage: "Howard Hanna updated office",
      team: "Second team",
      officeAddress: "200 Second Office",
    },
  };
  await createInquiry(next);
  await createInquiry(first); // A retry must not reapply old contact information.
  expect(
    await prisma.rosterAgent.findUniqueOrThrow({ where: { id: initial.id } }),
  ).toMatchObject({
    name: next.name,
    brokerage: next.payload.brokerage,
    team: next.payload.team,
    officeAddress: next.payload.officeAddress,
  });
  await createInquiry({
    requestId: randomUUID(),
    email,
    kind: "information",
    payload: { phone: "", brokerage: "", team: " ", officeAddress: " " },
  });
  expect(
    await prisma.rosterAgent.findUniqueOrThrow({ where: { id: initial.id } }),
  ).toMatchObject({
    name: next.name,
    team: "Second team",
    officeAddress: "200 Second Office",
    brokerage: next.payload.brokerage,
  });
  expect(
    await prisma.rosterAgent.count({ where: { normalizedEmail: email } }),
  ).toBe(1);
});
it("keeps dated notes newest-first, allows editing/deleting, rejects stale edits and denies other principals", async () => {
  const row = await prisma.rosterAgent.findUniqueOrThrow({
    where: { normalizedEmail: email },
  });
  const endpoint = `/roster/${row.id}/notes`;
  const first = await request(app())
    .post(endpoint)
    .send({ body: "First private note" })
    .expect(201);
  const second = await request(app())
    .post(endpoint)
    .send({ body: "Second private note" })
    .expect(201);
  expect(new Date(first.body.createdAt).getTime()).not.toBeNaN();
  const notes = await request(app()).get(endpoint).expect(200);
  expect(notes.body.map((n: { id: string }) => n.id)).toEqual([
    second.body.id,
    first.body.id,
  ]);
  await request(app())
    .patch(`${endpoint}/${first.body.id}`)
    .send({ body: "Edited private note", expectedRevision: 1 })
    .expect(200);
  await request(app())
    .patch(`${endpoint}/${first.body.id}`)
    .send({ body: "Stale", expectedRevision: 1 })
    .expect(409);
  await request(app())
    .post(endpoint)
    .send({ body: "", authorId: "forged" })
    .expect(400);
  const other = app({ ...owner, id: `other-${key}` });
  expect((await request(other).get(endpoint).expect(200)).body).toEqual([]);
  await request(other)
    .patch(`${endpoint}/${first.body.id}`)
    .send({ body: "No", expectedRevision: 2 })
    .expect(404);
  for (const role of ["agent", "client"] as const) {
    const forbidden = app({ ...owner, role });
    for (const method of ["get", "post", "patch", "delete"] as const) {
      await request(forbidden)
        [method](
          endpoint +
            (["patch", "delete"].includes(method) ? `/${first.body.id}` : ""),
        )
        .send({ body: "No", expectedRevision: 2 })
        .expect(403);
    }
    await request(forbidden).get(`/roster/${row.id}`).expect(403);
  }
  expect(
    JSON.stringify(
      (await request(app()).get(`/roster/${row.id}`).expect(200)).body,
    ),
  ).not.toContain("Edited private note");
  expect(
    JSON.stringify((await request(app()).get("/roster").expect(200)).body),
  ).not.toContain("Second private note");
  await request(app())
    .delete(`${endpoint}/${first.body.id}`)
    .send({ expectedRevision: 2 })
    .expect(200);
  expect(
    (await request(app()).get(endpoint).expect(200)).body.map(
      (n: { id: string }) => n.id,
    ),
  ).toEqual([second.body.id]);
});

it("backfills previously collected team and office independently from the latest nonblank inquiry without changing contact data", async () => {
  const { readFile } = await import("node:fs/promises");
  const migration = await readFile(
    "packages/db/prisma/migrations/20261205010000_roster_profile_notes/migration.sql",
    "utf8",
  );
  await prisma.$transaction(async (tx) => {
    // Transaction-local shadow tables exercise the actual upgrade SQL safely.
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE "RosterAgent" (id TEXT, "normalizedEmail" TEXT, name TEXT) ON COMMIT DROP',
    );
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE "Inquiry" (id TEXT, "rosterAgentId" TEXT, email TEXT, payload JSONB, "createdAt" TIMESTAMP) ON COMMIT DROP',
    );
    await tx.$executeRaw`INSERT INTO "RosterAgent" VALUES ('legacy-agent', 'legacy@example.test', 'Keep saved name')`;
    await tx.$executeRaw`INSERT INTO "Inquiry" VALUES ('old', 'legacy-agent', 'legacy@example.test', '{"team":"Earlier team","officeAddress":" Earlier office "}'::jsonb, '2026-12-01'), ('new', NULL, ' LEGACY@example.test ', '{"team":" New team ","officeAddress":" "}'::jsonb, '2026-12-02')`;
    for (const statement of migration
      .split('CREATE TABLE "RosterAgentNote"')[0]
      .split(";")
      .filter((s) => s.trim()))
      await tx.$executeRawUnsafe(statement);
    const rows = await tx.$queryRawUnsafe<
      { name: string; team: string; officeAddress: string }[]
    >('SELECT name, team, "officeAddress" FROM "RosterAgent"');
    expect(rows).toEqual([
      {
        name: "Keep saved name",
        team: "New team",
        officeAddress: "Earlier office",
      },
    ]);
  });
});

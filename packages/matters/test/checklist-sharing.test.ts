import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { ZodError } from "zod";
import { prisma } from "@weatherly/db";
import { createDocumentsRouter } from "@weatherly/documents";
import {
  HttpError,
  hashToken,
  newToken,
  sanitizeError,
  type Principal,
} from "@weatherly/platform";
import {
  addTask,
  addDeadline,
  createChecklistShare,
  getChecklistShare,
  copyChecklistShare,
  revokeChecklistShare,
  renewChecklistShare,
  getPublicChecklist,
  createMattersRouter,
  createPublicChecklistRouter,
  checklistPrivacyHeaders,
  getMatter,
  listMatters,
  updateTask,
  deleteTask,
  updateDeadline,
  updateMatter,
  reorderTasks,
  createMatter,
} from "../src/index";
import { changeFileLifecycle } from "../src/commands/file-actions";
import { addMatterPerson, updateMatterPerson } from "../src/people/commands";
import { seedMatterPeople } from "../src/people/seed";

const run = randomUUID();
const actors = Object.fromEntries(
  ["owner", "agent", "participant", "other", "client"].map((name) => [
    name,
    {
      id: `share-${name}-${run}`,
      name,
      email: `${name}-${run}@example.test`,
      role:
        name === "owner"
          ? "coordinator"
          : name === "client"
            ? "client"
            : "agent",
      sessionId: `synthetic-${run}`,
    },
  ]),
) as Record<string, Principal>;
const matterIds: string[] = [];
const previousEncryptionKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
const tokenFrom = (share: { url: string }) => new URL(share.url).hash.slice(1);

async function legacyAgentLink(actor: Principal, matterId: string) {
  const token = newToken();
  await prisma.checklistShare.create({
    data: {
      tokenHash: hashToken(token),
      matterId,
      issuedById: actor.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  return token;
}

async function fixture() {
  const matter = await prisma.matter.create({
    data: {
      title: "Synthetic client checklist",
      propertyAddress: "123 Synthetic Lane",
      side: "buyer",
      packageCode: "essentials",
      agentId: actors.agent.id,
      details: {
        contacts: [{ email: "private-client@example.test" }],
        notes: "SECRET_MATTER_DETAILS",
      },
      participants: {
        create: [
          { userId: actors.participant.id, role: "agent" },
          { userId: actors.client.id, role: "client" },
        ],
      },
      tasks: {
        create: [
          {
            title: "SECRET_COORDINATOR_TASK",
            visibility: "coordinator",
            position: 0,
            details: { body: "secret" },
          },
          {
            title: "First shared item",
            visibility: "client",
            position: 1,
            details: { body: "SECRET_TASK_DETAILS" },
          },
          { title: "SECRET_AGENT_TASK", visibility: "agent", position: 2 },
          {
            title: "Second shared item",
            visibility: "client",
            kind: "custom",
            position: 3,
            dueDate: "2026-11-01",
          },
        ],
      },
      notes: {
        create: {
          authorId: actors.owner.id,
          body: "SECRET_NOTE",
          visibility: "client",
        },
      },
      documents: {
        create: {
          name: "SECRET_DOCUMENT",
          mimeType: "application/pdf",
          createdById: actors.owner.id,
          visibility: "client",
        },
      },
      deadlines: {
        create: [
          {
            label: "Closing",
            date: "2026-12-01",
            status: "confirmed",
            sourceDocumentId: "SECRET_SOURCE",
            details: { body: "SECRET_DEADLINE_DETAILS" },
          },
          { label: "SECRET_PROPOSAL", date: "2026-11-20", status: "proposed" },
          { label: "Unknown date", status: "unknown" },
        ],
      },
    },
    include: {
      tasks: { orderBy: { position: "asc" } },
      deadlines: true,
      participants: true,
    },
  });
  matterIds.push(matter.id);
  return matter;
}

const app = express();
app.use(express.json());
app.use(
  "/api/public/checklist",
  checklistPrivacyHeaders,
  createPublicChecklistRouter(),
);
app.use(
  "/api/v1/matters",
  (req, _res, next) => {
    req.principal = actors[req.get("x-synthetic-actor") || ""];
    next();
  },
  createMattersRouter(),
);
app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND" } }));
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    res
      .status(
        error instanceof HttpError
          ? error.status
          : error instanceof ZodError
            ? 422
            : 500,
      )
      .json(sanitizeError(error));
  },
);

beforeAll(async () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 29).toString(
    "base64",
  );
  await prisma.user.createMany({
    data: Object.values(actors).map(({ id, name, email, role }) => ({
      id,
      name,
      email,
      role,
      twoFactorEnabled: role === "coordinator",
    })),
  });
  await prisma.auditEvent.createMany({
    data: Object.values(actors)
      .filter((actor) => actor.role === "agent")
      .map((actor) => ({
        actorId: actors.owner.id,
        entityType: "User",
        entityId: actor.id,
        action: "agent.access_override",
        details: {},
      })),
  });
});
afterAll(async () => {
  if (previousEncryptionKey === undefined)
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  else process.env.CREDENTIAL_ENCRYPTION_KEY = previousEncryptionKey;
  await prisma.matter.deleteMany({ where: { id: { in: matterIds } } });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: Object.values(actors).map((actor) => actor.id) } },
  });
  await prisma.agreement.deleteMany({
    where: { userId: { in: Object.values(actors).map((actor) => actor.id) } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: Object.values(actors).map((actor) => actor.id) } },
  });
  await prisma.$disconnect();
});

describe("canonical client checklist sharing", () => {
  it.each([
    { version: null, business: "hto" },
    { version: 1, business: "hto" },
    { version: null, business: "weatherly" },
    { version: 1, business: "weatherly" },
  ] as const)(
    "filters cash Clear to Close from every client route for $business checklist $version without changing stored tasks",
    async ({ version, business }) => {
      const matter = await fixture();
      await prisma.matter.update({
        where: { id: matter.id },
        data: {
          checklistVersion: version,
          business,
          details: { purchaseType: "cash" },
        },
      });
      const ctc = await prisma.task.create({
        data: {
          matterId: matter.id,
          title: "Clear to Close",
          stepKey: version === null ? null : "clear_to_close",
          visibility: "client",
          status: "pending",
          dueDate: "2026-12-09",
          dueAt: new Date("2026-12-09T17:00:00Z"),
          actualDate: "2026-12-10",
          details: { note: "Keep this saved note" },
          position: 10,
        },
      });
      await prisma.task.create({
        data: {
          matterId: matter.id,
          title: "Closing",
          stepKey: version === null ? null : "closing",
          visibility: "client",
          status: "pending",
          position: 11,
        },
      });
      await prisma.deadline.create({
        data: {
          matterId: matter.id,
          label: "Clear to Close",
          date: "2026-12-09",
          status: "confirmed",
          details: { visibility: "client" },
        },
      });
      const token = tokenFrom(
        await createChecklistShare(actors.owner, matter.id),
      );
      for (const status of ["pending", "completed"]) {
        await prisma.task.update({ where: { id: ctc.id }, data: { status } });
        const before = await prisma.task.findMany({
          where: { matterId: matter.id },
          orderBy: { id: "asc" },
        });
        const beforeDates = await prisma.deadline.findMany({
          where: { matterId: matter.id },
          orderBy: { id: "asc" },
        });
        const publicView = await getPublicChecklist(token);
        const client = await getMatter(actors.client, matter.id);
        const listed = (await listMatters(actors.client)).find(
          (row) => row.id === matter.id,
        )!;
        for (const result of [publicView, client, listed]) {
          expect(
            result.tasks.some(
              (task) => task.id === ctc.id || task.title === "Clear to Close",
            ),
          ).toBe(false);
          expect(
            result.deadlines.some(
              (deadline) => deadline.label === "Clear to Close",
            ),
          ).toBe(false);
        }
        for (const actor of [actors.owner, actors.agent]) {
          expect(
            (await getMatter(actor, matter.id)).tasks.find(
              (task) => task.id === ctc.id,
            )?.status,
          ).toBe(status);
        }
        expect(
          await prisma.task.findMany({
            where: { matterId: matter.id },
            orderBy: { id: "asc" },
          }),
        ).toEqual(before);
        expect(
          await prisma.deadline.findMany({
            where: { matterId: matter.id },
            orderBy: { id: "asc" },
          }),
        ).toEqual(beforeDates);
      }
      await prisma.matter.update({
        where: { id: matter.id },
        data: { details: { purchaseType: "financed" } },
      });
      for (const result of [
        await getPublicChecklist(token),
        await getMatter(actors.client, matter.id),
        (await listMatters(actors.client)).find((row) => row.id === matter.id)!,
      ]) {
        expect(result.tasks.find((task) => task.id === ctc.id)?.status).toBe(
          "completed",
        );
      }
      await prisma.matter.update({
        where: { id: matter.id },
        data: { details: { purchaseType: "cash" } },
      });
      expect(
        (await getPublicChecklist(token)).tasks.some(
          (task) => task.id === ctc.id,
        ),
      ).toBe(false);
    },
  );

  it("returns a fragment-only 256-bit secret once and persists no bearer material in metadata/audit", async () => {
    const matter = await fixture();
    const share = await createChecklistShare(actors.owner, matter.id);
    const token = tokenFrom(share);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(new URL(share.url).pathname).toBe("/checklist");
    expect(new URL(share.url).search).toBe("");
    const stored = await prisma.checklistShare.findUniqueOrThrow({
      where: { matterId: matter.id },
    });
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    const metadata = await getChecklistShare(actors.agent, matter.id);
    expect(metadata.active).toBe(true);
    expect(Object.keys(metadata).sort()).toEqual([
      "active",
      "canCopy",
      "canRenew",
      "createdAt",
      "expired",
      "expiresAt",
      "expiresOn",
      "expiryKind",
      "id",
      "revoked",
    ]);
    const audits = await prisma.auditEvent.findMany({
      where: { matterId: matter.id },
    });
    expect(audits.some((a) => a.action === "checklist_share.rotated")).toBe(
      true,
    );
    expect(JSON.stringify({ metadata, audits })).not.toContain(token);
    expect(JSON.stringify({ metadata, audits })).not.toContain(
      stored.tokenHash,
    );
  });

  it("lets Ireland rotate and authorized agents copy the same generation", async () => {
    const matter = await fixture();
    await expect(
      createChecklistShare(actors.other, matter.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createChecklistShare(actors.client, matter.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      getChecklistShare(actors.client, matter.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      revokeChecklistShare(actors.other, matter.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createChecklistShare(actors.participant, matter.id),
    ).rejects.toMatchObject({ status: 403 });
    const share = await createChecklistShare(actors.owner, matter.id);
    const copied = await copyChecklistShare(actors.participant, matter.id);
    expect(copied).toMatchObject({ url: share.url, id: share.id });
    expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
      matter.id,
    );
    const membership = matter.participants.find(
      (p) => p.userId === actors.participant.id,
    )!;
    await prisma.matterParticipant.update({
      where: { id: membership.id },
      data: { revokedAt: new Date() },
    });
    await expect(
      getChecklistShare(actors.participant, matter.id),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      copyChecklistShare(actors.participant, matter.id),
    ).rejects.toMatchObject({ status: 404 });
    expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
      matter.id,
    );
    expect((await getChecklistShare(actors.owner, matter.id)).active).toBe(
      true,
    );
  });

  it("uses current HTO membership when an agent copies a coordinator link", async () => {
    const matter = await fixture();
    const share = await createChecklistShare(actors.owner, matter.id);
    const agent = actors.agent;
    const roster = await prisma.rosterAgent.create({
      data: { userId: agent.id, name: "Synthetic HTO Agent", business: "hto" },
    });
    await prisma.auditEvent.deleteMany({
      where: { entityId: agent.id, action: "agent.access_override" },
    });
    try {
      expect((await copyChecklistShare(agent, matter.id)).url).toBe(share.url);
      await prisma.rosterAgent.update({
        where: { id: roster.id },
        data: { business: "weatherly" },
      });
      await expect(copyChecklistShare(agent, matter.id)).rejects.toMatchObject({
        status: 404,
      });
      expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
        matter.id,
      );
    } finally {
      await prisma.rosterAgent.delete({ where: { id: roster.id } });
      await prisma.auditEvent.create({
        data: {
          actorId: actors.owner.id,
          entityType: "User",
          entityId: agent.id,
          action: "agent.access_override",
          details: {},
        },
      });
    }
  });

  it("keeps directory edits and replacements out of saved deal snapshots", async () => {
    const matter = await fixture();
    await prisma.$transaction((tx) =>
      seedMatterPeople(tx, actors.owner, matter.id, [
        {
          role: "lender",
          name: "Intake lender",
          email: "intake@example.test",
          phone: "",
        },
        {
          role: "co_op_agent",
          name: "Intake other agent",
          email: "",
          phone: "",
        },
      ]),
    );
    const original = await prisma.matterContact.findMany({
      where: { matterId: matter.id },
    });
    expect(original.find((person) => person.role === "lender")).toMatchObject({
      shareWithAgent: true,
      shareWithClient: true,
    });
    expect(
      original.find((person) => person.role === "co_op_agent"),
    ).toMatchObject({
      shareWithAgent: true,
      shareWithClient: false,
    });
    await expect(
      addMatterPerson(actors.agent, matter.id, {
        role: "title_rep",
        name: "Denied",
        email: "",
        phone: "",
      }),
    ).rejects.toMatchObject({ status: 403 });
    const added = await addMatterPerson(actors.owner, matter.id, {
      role: "title_rep",
      name: "Saved title rep",
      email: "original@example.test",
      phone: "",
    });
    expect(added).toMatchObject({
      shareWithAgent: false,
      shareWithClient: false,
    });
    await prisma.businessContact.update({
      where: { id: added.directoryContactId! },
      data: { email: "updated@example.test" },
    });
    const replacement = await addMatterPerson(actors.owner, matter.id, {
      role: "title_rep",
      name: "Replacement title rep",
      email: "replacement@example.test",
      phone: "",
      replace: { id: added.id, expectedRevision: added.revision },
    });
    const retired = await prisma.matterContact.findUniqueOrThrow({
      where: { id: added.id },
    });
    expect(retired.email).toBe("original@example.test");
    expect(retired.retiredAt).toBeInstanceOf(Date);
    await expect(
      updateMatterPerson(actors.owner, matter.id, replacement.id, {
        expectedRevision: replacement.revision + 1,
        shareWithClient: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("projects only the intended matter, current client tasks and confirmed dated deadlines", async () => {
    const matter = await fixture();
    const other = await fixture();
    const share = await createChecklistShare(actors.owner, matter.id);
    const result = await getPublicChecklist(tokenFrom(share));
    expect(Object.keys(result).sort()).toEqual([
      "clientRequests",
      "deadlines",
      "documents",
      "matter",
      "people",
      "tasks",
    ]);
    expect(Object.keys(result.matter).sort()).toEqual([
      "businessEmail",
      "closedOn",
      "id",
      "propertyAddress",
      "side",
      "stage",
      "title",
    ]);
    expect(result.tasks.map((task) => task.title)).toEqual([
      "First shared item",
      "Second shared item",
    ]);
    // Canonical positions are 1 and 3 with private steps interleaved.
    // Public positions must not disclose those hidden steps.
    expect(result.tasks.map((task) => task.position)).toEqual([0, 1]);
    expect(
      (await getMatter(actors.client, matter.id)).tasks.map(
        (task) => task.position,
      ),
    ).toEqual([0, 1]);
    expect(
      (await getMatter(actors.agent, matter.id)).tasks.map(
        (task) => task.position,
      ),
    ).toEqual([0, 1, 2]);
    expect(
      (await listMatters(actors.client))
        .find((row) => row.id === matter.id)!
        .tasks.map((task) => task.position),
    ).toEqual([0, 1]);
    expect(
      (await listMatters(actors.agent))
        .find((row) => row.id === matter.id)!
        .tasks.map((task) => task.position),
    ).toEqual([0, 1, 2]);
    for (const task of result.tasks)
      expect(Object.keys(task).sort()).toEqual([
        ...(task.dueDate ? ["dateLabel"] : []),
        "dueDate",
        "id",
        "position",
        "status",
        "title",
      ]);
    expect(result.deadlines.map((deadline) => deadline.label)).toEqual([
      "Closing",
    ]);
    expect(Object.keys(result.deadlines[0]).sort()).toEqual([
      "date",
      "id",
      "label",
    ]);
    expect(JSON.stringify(result)).not.toContain("SECRET_");
    expect(JSON.stringify(result)).not.toContain("private-client");
    expect(JSON.stringify(result)).not.toContain(other.id);
  });

  it("shows only explicitly published legacy portal documents and approved client names", async () => {
    const matter = await fixture();
    await prisma.matter.update({
      where: { id: matter.id },
      data: {
        stage: "closed",
        details: {
          closeOut: { at: "2026-11-11T15:00:00.000Z", byId: actors.owner.id },
          clients: [{ name: "RAW-PRIVATE-NAME" }],
        },
      },
    });
    await prisma.matterContact.createMany({
      data: [
        {
          matterId: matter.id,
          name: "Synthetic Shared Client",
          role: "client",
          shareWithAgent: true,
        },
        { matterId: matter.id, name: "PRIVATE-CLIENT", role: "client" },
        {
          matterId: matter.id,
          name: "Synthetic Client Team",
          role: "title_rep",
          shareWithClient: true,
        },
      ],
    });
    await prisma.task.create({
      data: {
        matterId: matter.id,
        title: "Private Closing",
        stepKey: "closing",
        visibility: "coordinator",
        actualDate: "2026-12-15",
      },
    });
    const bytes = Buffer.from("Published legacy document");
    const doc = await prisma.document.create({
      data: {
        matterId: matter.id,
        name: "Published legacy.pdf",
        mimeType: "application/pdf",
        createdById: actors.owner.id,
        visibility: "coordinator",
        shareWithClient: true,
        shareWithAgent: false,
        versions: {
          create: {
            objectKey: "synthetic/" + randomUUID(),
            version: 1,
            size: bytes.length,
            checksum: createHash("sha256").update(bytes).digest("hex"),
          },
        },
      },
    });
    const share = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    await renewChecklistShare(actors.owner, matter.id);
    const bearer = await getPublicChecklist(share);
    expect(bearer).toMatchObject({
      matter: { side: "buyer", closedOn: "2026-11-11T15:00:00.000Z" },
      people: [{ name: "Synthetic Client Team" }],
      documents: [{ id: doc.id }],
    });
    const client = await getMatter(actors.client, matter.id);
    expect(client).toMatchObject({
      people: bearer.people,
      documents: bearer.documents,
    });
    const agent = (
      await listMatters(actors.agent, { q: "Shared Client" })
    ).find(({ id }) => id === matter.id);
    expect(agent).toMatchObject({
      clientNames: ["Synthetic Shared Client"],
      closedOn: "2026-11-11T15:00:00.000Z",
    });
    expect(await listMatters(actors.agent, { q: "PRIVATE-CLIENT" })).toEqual(
      [],
    );
    const detail = await getMatter(actors.agent, matter.id);
    expect(JSON.stringify(detail)).not.toMatch(
      /PRIVATE-CLIENT|RAW-PRIVATE-NAME|SECRET_NOTE|Published legacy\.pdf/,
    );
    expect(JSON.stringify(bearer)).not.toMatch(
      /SECRET_DOCUMENT|RAW-PRIVATE-NAME|objectKey/,
    );
    const server = express().use(
      "/public",
      createPublicChecklistRouter(async () => bytes),
    );
    const download = await request(server)
      .get(`/public/documents/${doc.id}/download`)
      .set("Authorization", `Bearer ${share}`);
    expect(download.status).toBe(200);
    expect(download.body).toEqual(bytes);
    await prisma.matter.update({
      where: { id: matter.id },
      data: { checklistVersion: 1 },
    });
    await prisma.task.update({
      where: { matterId_stepKey: { matterId: matter.id, stepKey: "closing" } },
      data: { visibility: "client", status: "not_applicable" },
    });
    expect((await getPublicChecklist(share)).matter.closedOn).toBe(
      "2026-11-11T15:00:00.000Z",
    );
    expect(await getMatter(actors.client, matter.id)).toMatchObject({
      closedOn: "2026-11-11T15:00:00.000Z",
    });
  });

  it("preserves the other legacy document grant without publishing it from an agent-only toggle", async () => {
    const matter = await fixture();
    const doc = await prisma.document.findFirstOrThrow({
      where: { matterId: matter.id },
    });
    await prisma.documentVersion.createMany({
      data: [1, 2].map((version) => ({
        documentId: doc.id,
        objectKey: "synthetic/" + randomUUID(),
        checksum: "synthetic",
        version,
        size: 9,
      })),
    });
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    const server = express()
      .use(express.json())
      .use((req, _res, next) => {
        req.principal = actors[req.get("x-synthetic-actor") || "owner"];
        next();
      })
      .use("/documents", createDocumentsRouter());
    const change = await request(server)
      .patch(`/documents/${doc.id}`)
      .send({ expectedRevision: doc.revision, shareWithAgent: false });
    expect(change.status, change.text).toBe(200);
    expect(change.body).toMatchObject({
      visibility: "client",
      shareWithAgent: false,
      shareWithClient: null,
    });
    expect((await getPublicChecklist(token)).documents).toEqual([]);
    const readClient = () =>
      request(server)
        .get(`/documents/${doc.id}`)
        .set("x-synthetic-actor", "client");
    const legacy = await readClient();
    expect(legacy.status).toBe(200);
    expect(
      legacy.body.versions.map(({ version }: { version: number }) => version),
    ).toEqual([2, 1]);
    const generic = await request(server)
      .patch(`/documents/${doc.id}`)
      .send({ expectedRevision: change.body.revision, visibility: "client" });
    expect(generic.status).toBe(200);
    expect(generic.body.shareWithClient).toBeNull();
    expect((await getPublicChecklist(token)).documents).toEqual([]);
    const publish = await request(server)
      .patch(`/documents/${doc.id}`)
      .send({ expectedRevision: generic.body.revision, shareWithClient: true });
    expect(publish.status).toBe(200);
    expect((await getPublicChecklist(token)).documents).toEqual([
      expect.objectContaining({ id: doc.id }),
    ]);
    expect(
      (await readClient()).body.versions.map(
        ({ version }: { version: number }) => version,
      ),
    ).toEqual([2]);
    for (const stage of ["closed", "terminated"]) {
      await prisma.matter.update({ where: { id: matter.id }, data: { stage } });
      const current = await prisma.document.findUniqueOrThrow({
        where: { id: doc.id },
      });
      const changeCategory = await request(server)
        .patch(`/documents/${doc.id}`)
        .send({ expectedRevision: current.revision, category: "contract" });
      expect(changeCategory.status).toBe(409);
      const withdraw = await request(server)
        .patch(`/documents/${doc.id}`)
        .send({ expectedRevision: current.revision, shareWithClient: false });
      expect(withdraw.status, withdraw.text).toBe(200);
      expect((await getPublicChecklist(token)).documents).toEqual([]);
      const publishAgain = await request(server)
        .patch(`/documents/${doc.id}`)
        .send({
          expectedRevision: withdraw.body.revision,
          shareWithClient: true,
        });
      expect(publishAgain.status, publishAgain.text).toBe(200);
      expect((await getPublicChecklist(token)).documents).toEqual([
        expect.objectContaining({ id: doc.id }),
      ]);
    }
  });

  it("uses the original receipt for its submitting agent rather than later coordinator edits", async () => {
    const matter = await fixture();
    await prisma.matter.update({
      where: { id: matter.id },
      data: {
        stage: "pending_review",
        details: {
          referenceIntake: { notes: "PRIVATE EDIT" },
          fileReview: { status: "pending" },
        },
      },
    });
    const receipt = await prisma.intakeSubmission.create({
      data: {
        draftId: randomUUID(),
        idempotencyKey: randomUUID(),
        userId: actors.agent.id,
        matterId: matter.id,
        snapshot: { referenceIntake: { notes: "Original submission" } },
      },
    });
    try {
      expect(await getMatter(actors.agent, matter.id)).toMatchObject({
        details: { referenceIntake: { notes: "Original submission" } },
      });
      const participant = await getMatter(actors.participant, matter.id);
      expect(JSON.stringify(participant)).not.toMatch(
        /PRIVATE EDIT|Original submission/,
      );
    } finally {
      await prisma.intakeSubmission.delete({ where: { id: receipt.id } });
    }
  });

  it("uses one canonical milestone for four visibility combinations and safe short notes/appointments, with all ongoing writes restricted to Ireland", async () => {
    const matter = await fixture();
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    const created = [];
    for (const visibility of ["coordinator", "agent", "client_only", "client"])
      created.push(
        await addTask(actors.owner, matter.id, {
          title: `Milestone ${visibility}`,
          visibility,
          note: "Bring identification",
          appointmentAt: "2026-11-06T10:00:00-05:00",
          details: { privateContext: "SECRET_INTERNAL_TASK" },
        }),
      );
    await prisma.matter.update({
      where: { id: matter.id },
      data: {
        details: {
          workflow: {
            definition: {
              steps: [
                {
                  key: "private-template-step",
                  title: "SECRET_CLIENT_ONLY_TEMPLATE_STEP",
                  kind: "checklist",
                  visibility: "client_only",
                },
              ],
            },
          },
          fileReview: {
            status: "confirmed",
            unresolvedDates: [{ reason: "SECRET_COORDINATOR_REASON" }],
          },
          sourceConflicts: [{ key: "SECRET_SOURCE_REVIEW_KEY" }],
        },
      },
    });
    const privateProjection = await getMatter(actors.agent, matter.id);
    expect(JSON.stringify(privateProjection)).not.toContain(
      "SECRET_CLIENT_ONLY_TEMPLATE_STEP",
    );
    expect(JSON.stringify(privateProjection)).not.toContain(
      "SECRET_COORDINATOR_REASON",
    );
    expect(JSON.stringify(privateProjection)).not.toContain(
      "SECRET_SOURCE_REVIEW_KEY",
    );
    expect(
      JSON.stringify(
        (await listMatters(actors.agent)).find((row) => row.id === matter.id),
      ),
    ).not.toContain("SECRET_CLIENT_ONLY_TEMPLATE_STEP");
    const expected = {
      coordinator: ["coordinator", "agent", "client_only", "client"],
      agent: ["agent", "client"],
      client: ["client_only", "client"],
    };
    for (const actor of [actors.owner, actors.agent, actors.client]) {
      const view = await getMatter(actor, matter.id);
      expect(
        view.tasks
          .filter((t) => t.title.startsWith("Milestone "))
          .map((t) => t.title),
      ).toEqual(
        expected[actor.role as keyof typeof expected].map(
          (v) => `Milestone ${v}`,
        ),
      );
      const listed = (await listMatters(actor)).find(
        (m) => m.id === matter.id,
      )!;
      expect(
        listed.tasks
          .filter((t) => t.title.startsWith("Milestone "))
          .map((t) => t.title),
      ).toEqual(
        expected[actor.role as keyof typeof expected].map(
          (v) => `Milestone ${v}`,
        ),
      );
      const task = view.tasks.find(
        (t) =>
          t.title ===
          `Milestone ${actor.role === "coordinator" ? "coordinator" : actor.role === "agent" ? "agent" : "client_only"}`,
      );
      expect(task).toMatchObject({
        appointmentAt: "2026-11-06T10:00:00-05:00",
      });
      if (actor.role === "client") expect(task).not.toHaveProperty("note");
      else expect(task).toHaveProperty("note", "Bring identification");
    }
    const publicView = await getPublicChecklist(token);
    expect(
      publicView.tasks
        .filter((t) => t.title.startsWith("Milestone "))
        .map((t) => t.title),
    ).toEqual(["Milestone client_only", "Milestone client"]);
    expect(publicView.tasks.at(-1)).toMatchObject({
      appointmentAt: "2026-11-06T10:00:00-05:00",
    });
    expect(publicView.tasks.at(-1)).not.toHaveProperty("note");
    expect(JSON.stringify(publicView)).not.toContain("SECRET_INTERNAL_TASK");
    const task = created[3];
    for (const actor of [actors.agent, actors.client]) {
      await expect(
        addTask(actor, matter.id, { title: "Forbidden" }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        updateTask(actor, matter.id, task.id, {
          expectedRevision: task.revision,
          status: "completed",
          note: "Forbidden",
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        deleteTask(actor, matter.id, task.id, {
          expectedRevision: task.revision,
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        addDeadline(actor, matter.id, { label: "Forbidden" }),
      ).rejects.toMatchObject({ status: 403 });
      if (actor.role === "client")
        await expect(
          createChecklistShare(actor, matter.id),
        ).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      addTask(actors.owner, matter.id, {
        title: "Too long",
        note: "x".repeat(1001),
      }),
    ).rejects.toBeDefined();
    await expect(
      addTask(actors.owner, matter.id, {
        title: "No timezone",
        appointmentAt: "2026-11-06T10:00:00",
      }),
    ).rejects.toBeDefined();
    await updateTask(actors.owner, matter.id, task.id, {
      expectedRevision: task.revision,
      status: "completed",
      note: "Confirmed by Ireland",
      appointmentAt: null,
    });
    expect(
      (await getPublicChecklist(token)).tasks.find((t) => t.id === task.id),
    ).toMatchObject({
      status: "completed",
      appointmentAt: null,
    });
    expect(
      (await getPublicChecklist(token)).tasks.find((t) => t.id === task.id),
    ).not.toHaveProperty("note");
  });

  it("shares client requests only when both explicit kind and client visibility are selected, using the same live task records", async () => {
    const matter = await fixture();
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    expect((await getPublicChecklist(token)).clientRequests).toEqual([]);
    const shared = await addTask(actors.owner, matter.id, {
      title: "Please provide your insurance information",
      kind: "client_request",
      visibility: "client",
      details: { privateNote: "SECRET_REQUEST_DETAILS" },
    });
    await addTask(actors.owner, matter.id, {
      title: "SECRET_PRIVATE_REQUEST",
      kind: "client_request",
      visibility: "coordinator",
    });
    await addTask(actors.owner, matter.id, {
      title: "SECRET_AGENT_REQUEST",
      kind: "client_request",
      visibility: "agent",
    });
    await addTask(actors.owner, matter.id, {
      title: "Ordinary shared checklist",
      kind: "checklist",
      visibility: "client",
      details: { clientRequest: true },
    });
    const projection = await getPublicChecklist(token);
    expect(projection.clientRequests).toEqual([
      expect.objectContaining({
        id: shared.id,
        title: shared.title,
        status: "pending",
      }),
    ]);
    expect(Object.keys(projection.clientRequests[0]).sort()).toEqual([
      "dueDate",
      "id",
      "position",
      "status",
      "title",
    ]);
    expect(JSON.stringify(projection)).not.toContain("SECRET_");
    const changed = await updateTask(actors.owner, matter.id, shared.id, {
      expectedRevision: shared.revision,
      status: "completed",
    });
    expect((await getPublicChecklist(token)).clientRequests[0].status).toBe(
      "completed",
    );
    expect(
      (await getPublicChecklist(token)).tasks.find((t) => t.id === shared.id)
        ?.status,
    ).toBe("completed");
    if (!("revision" in changed)) throw Error("Expected updated task");
    await updateTask(actors.owner, matter.id, shared.id, {
      expectedRevision: changed.revision,
      visibility: "agent",
    });
    expect((await getPublicChecklist(token)).clientRequests).toEqual([]);
    await revokeChecklistShare(actors.owner, matter.id);
    await expect(getPublicChecklist(token)).rejects.toMatchObject({
      code: "CHECKLIST_UNAVAILABLE",
    });
  });

  it("reflects canonical additions, completions, dates, removals and visibility withdrawals on subsequent reads", async () => {
    const matter = await fixture();
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    const initialRevision = matter.revision;
    const task = await addTask(actors.owner, matter.id, {
      title: "New shared work",
      visibility: "client",
    });
    expect(task.position).toBe(4);
    expect((await getPublicChecklist(token)).tasks.at(-1)?.id).toBe(task.id);
    const updated = await updateTask(actors.owner, matter.id, task.id, {
      expectedRevision: task.revision,
      status: "completed",
      dueDate: "2026-11-05",
    });
    if (!updated || !("revision" in updated))
      throw new Error("Task update must return the saved task");
    expect((await getPublicChecklist(token)).tasks.at(-1)).toMatchObject({
      status: "completed",
      dueDate: "2026-11-05",
    });
    const hidden = await updateTask(actors.owner, matter.id, task.id, {
      expectedRevision: updated!.revision,
      visibility: "coordinator",
    });
    if (!hidden || !("revision" in hidden))
      throw new Error("Task update must return the saved task");
    expect(
      (await getPublicChecklist(token)).tasks.some((t) => t.id === task.id),
    ).toBe(false);
    await deleteTask(actors.owner, matter.id, task.id, {
      expectedRevision: hidden!.revision,
    });
    const deadline = await addDeadline(actors.owner, matter.id, {
      label: "Walkthrough",
      status: "confirmed",
      date: "2026-11-30",
      visibility: "client",
    });
    expect(
      (await getPublicChecklist(token)).deadlines.some(
        (d) => d.id === deadline.id,
      ),
    ).toBe(true);
    await updateDeadline(actors.owner, matter.id, deadline.id, {
      expectedRevision: deadline.revision,
      status: "proposed",
      date: "2026-11-29",
    });
    expect(
      (await getPublicChecklist(token)).deadlines.some(
        (d) => d.id === deadline.id,
      ),
    ).toBe(false);
    const current = await getMatter(actors.owner, matter.id);
    expect(current.revision).toBeGreaterThan(initialRevision);
    await updateMatter(actors.owner, matter.id, {
      expectedRevision: current.revision,
      stage: "closing",
      title: "Updated checklist",
    });
    expect((await getPublicChecklist(token)).matter).toMatchObject({
      title: "Updated checklist",
      stage: "closing",
    });
  });

  it("atomically rotates a single canonical share, revokes idempotently, and enforces expiry", async () => {
    const matter = await fixture();
    const first = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    const second = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    expect(second).not.toBe(first);
    await expect(getPublicChecklist(first)).rejects.toMatchObject({
      status: 404,
    });
    expect((await getPublicChecklist(second)).matter.id).toBe(matter.id);
    expect(
      await prisma.checklistShare.count({ where: { matterId: matter.id } }),
    ).toBe(1);
    await revokeChecklistShare(actors.owner, matter.id);
    await revokeChecklistShare(actors.owner, matter.id);
    await expect(getPublicChecklist(second)).rejects.toMatchObject({
      status: 404,
    });
    const expired = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    await prisma.checklistShare.update({
      where: { matterId: matter.id },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    // The original generation-based expiration no longer cuts off an open file.
    expect((await getPublicChecklist(expired)).matter.id).toBe(matter.id);
    expect((await getChecklistShare(actors.owner, matter.id)).active).toBe(
      true,
    );
    await expect(
      createChecklistShare(actors.owner, matter.id, {
        expiresAt: new Date(Date.now() - 10000).toISOString(),
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  describe("lifecycle-based portal expiration", () => {
    const effects = { onTransition: async () => {} };
    async function action(id: string, input: Record<string, unknown>) {
      const row = await prisma.matter.findUniqueOrThrow({ where: { id } });
      return changeFileLifecycle(
        actors.owner,
        id,
        { ...input, expectedRevision: row.revision },
        effects,
      );
    }
    async function at<T>(now: string, work: () => Promise<T>) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(now));
      try {
        return await work();
      } finally {
        vi.useRealTimers();
      }
    }
    it("keeps existing open links active regardless of their old saved expiration", async () => {
      const matter = await fixture();
      const share = await createChecklistShare(actors.owner, matter.id);
      await prisma.checklistShare.update({
        where: { matterId: matter.id },
        data: { expiresAt: new Date("2020-01-01") },
      });
      for (const stage of ["listing", "under_contract", "closing"]) {
        await prisma.matter.update({
          where: { id: matter.id },
          data: { stage },
        });
        expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
          matter.id,
        );
        expect(await getChecklistShare(actors.owner, matter.id)).toMatchObject({
          active: true,
          expiresAt: null,
          expiryKind: "open",
          canRenew: false,
        });
        expect((await copyChecklistShare(actors.agent, matter.id)).url).toBe(
          share.url,
        );
      }
    });
    it("expires 30 calendar days after the actual closing date, not the scheduled date or close-out click", async () =>
      at("2026-12-17T18:00:00Z", async () => {
        const matter = await fixture();
        const share = await createChecklistShare(actors.owner, matter.id);
        await prisma.task.create({
          data: {
            matterId: matter.id,
            title: "Closing",
            stepKey: "closing",
            dueDate: "2030-01-01",
            actualDate: "2026-12-15",
          },
        });
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-30",
        });
        expect(await getChecklistShare(actors.owner, matter.id)).toMatchObject({
          active: true,
          expiryKind: "closed",
          expiresOn: "2026-12-30",
          expiresAt: new Date("2026-12-31T05:00:00Z"),
          canRenew: true,
        });
        vi.setSystemTime(new Date("2026-12-31T04:59:59.999Z"));
        expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
          matter.id,
        );
        vi.setSystemTime(new Date("2026-12-31T05:00:00Z"));
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410, code: "CHECKLIST_EXPIRED" });
        expect(await getChecklistShare(actors.owner, matter.id)).toMatchObject({
          active: false,
          expired: true,
        });
        await expect(
          copyChecklistShare(actors.agent, matter.id),
        ).rejects.toMatchObject({ status: 404 });
      }));
    it("expires seven days after termination, and archival cannot bypass the cutoff", async () =>
      at("2026-12-17T18:00:00Z", async () => {
        const matter = await fixture();
        const share = await createChecklistShare(actors.owner, matter.id);
        await action(matter.id, { action: "terminate" });
        expect(await getChecklistShare(actors.owner, matter.id)).toMatchObject({
          active: true,
          expiryKind: "terminated",
          expiresOn: "2026-12-24",
          expiresAt: new Date("2026-12-25T05:00:00Z"),
        });
        await prisma.matter.update({
          where: { id: matter.id },
          data: { stage: "archived" },
        });
        vi.setSystemTime(new Date("2026-12-25T05:00:00Z"));
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410 });
      }));
    it("renews the same expired link for 30 days from today without changing the file or checklist", async () =>
      at("2026-12-17T18:00:00Z", async () => {
        const matter = await fixture();
        const share = await createChecklistShare(actors.owner, matter.id);
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-01",
        });
        const before = await prisma.matter.findUniqueOrThrow({
          where: { id: matter.id },
          include: { tasks: true },
        });
        const jobs = await prisma.outboxJob.count();
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410 });
        expect(
          await renewChecklistShare(actors.owner, matter.id),
        ).toMatchObject({
          active: true,
          expiresOn: "2027-01-16",
          expiresAt: new Date("2027-01-17T05:00:00Z"),
        });
        expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
          matter.id,
        );
        expect((await copyChecklistShare(actors.agent, matter.id)).url).toBe(
          share.url,
        );
        expect(
          await prisma.matter.findUniqueOrThrow({
            where: { id: matter.id },
            include: { tasks: true },
          }),
        ).toEqual(before);
        expect(await prisma.outboxJob.count()).toBe(jobs);
        vi.setSystemTime(new Date("2027-01-17T05:00:00Z"));
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410 });
      }));
    it("preserves a renewal while replacing the token, but never revives a revoked token", async () =>
      at("2026-12-17T18:00:00Z", async () => {
        const matter = await fixture();
        const share = await createChecklistShare(actors.owner, matter.id);
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-01",
        });
        await renewChecklistShare(actors.owner, matter.id);
        const replacement = await createChecklistShare(actors.owner, matter.id);
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 404 });
        expect(
          (await getPublicChecklist(tokenFrom(replacement))).matter.id,
        ).toBe(matter.id);
        await revokeChecklistShare(actors.owner, matter.id);
        await expect(
          renewChecklistShare(actors.owner, matter.id),
        ).rejects.toMatchObject({ status: 409 });
        await action(matter.id, { action: "reopen" });
        await expect(
          getPublicChecklist(tokenFrom(replacement)),
        ).rejects.toMatchObject({ status: 404 });
      }));
    it("reactivates an expired link on reopen, and does not reuse renewal from an earlier close-out", async () =>
      at("2026-12-17T18:00:00Z", async () => {
        const matter = await fixture();
        const share = await createChecklistShare(actors.owner, matter.id);
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-01",
        });
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410 });
        await action(matter.id, { action: "reopen" });
        expect((await getPublicChecklist(tokenFrom(share))).matter.id).toBe(
          matter.id,
        );
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-01",
        });
        await renewChecklistShare(actors.owner, matter.id);
        await action(matter.id, { action: "reopen" });
        // A fresh close-out must not inherit renewal, even at the same clock instant.
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-11-01",
        });
        await expect(
          getPublicChecklist(tokenFrom(share)),
        ).rejects.toMatchObject({ status: 410 });
      }));
    it("rejects agent/client renewal and renewal of open files", async () => {
      const matter = await fixture();
      await createChecklistShare(actors.owner, matter.id);
      await expect(
        renewChecklistShare(actors.agent, matter.id),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        renewChecklistShare(actors.client, matter.id),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        renewChecklistShare(actors.owner, matter.id),
      ).rejects.toMatchObject({ status: 409 });
    });
    it("uses local calendar days across daylight saving time", async () =>
      at("2026-03-07T18:00:00Z", async () => {
        const matter = await fixture();
        await createChecklistShare(actors.owner, matter.id);
        await action(matter.id, {
          action: "close_out",
          actualClosingDate: "2026-03-07",
        });
        expect(await getChecklistShare(actors.owner, matter.id)).toMatchObject({
          expiresOn: "2026-04-06",
          expiresAt: new Date("2026-04-07T04:00:00Z"),
        });
      }));
  });

  it("serializes simultaneous rotations and leaves only the final token usable", async () => {
    const matter = await fixture();
    const shares = await Promise.all([
      createChecklistShare(actors.owner, matter.id),
      createChecklistShare(actors.owner, matter.id),
    ]);
    expect(shares[0].id).not.toBe(shares[1].id);
    const results = await Promise.allSettled(
      shares.map((share) => getPublicChecklist(tokenFrom(share))),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      await prisma.checklistShare.count({ where: { matterId: matter.id } }),
    ).toBe(1);
  });

  it("withdraws links when the issuer is reassigned, downgraded or account-revoked", async () => {
    const matter = await fixture();
    const agentToken = await legacyAgentLink(actors.agent, matter.id);
    await prisma.matter.update({
      where: { id: matter.id },
      data: { agentId: actors.other.id },
    });
    await expect(getPublicChecklist(agentToken)).rejects.toMatchObject({
      status: 404,
    });
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    try {
      await prisma.user.update({
        where: { id: actors.owner.id },
        data: { role: "client" },
      });
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      await prisma.user.update({
        where: { id: actors.owner.id },
        data: { role: "coordinator" },
      });
    }
    const event = await prisma.auditEvent.create({
      data: {
        actorId: actors.owner.id,
        action: "identity.access_revoked",
        entityType: "User",
        entityId: actors.owner.id,
        details: {},
      },
    });
    try {
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
      expect((await getChecklistShare(actors.other, matter.id)).active).toBe(
        false,
      );
    } finally {
      await prisma.auditEvent.delete({ where: { id: event.id } });
    }
  });

  it("rechecks agent agreements and permits coordinators without MFA in production", async () => {
    const matter = await fixture();
    const token = await legacyAgentLink(actors.agent, matter.id);
    try {
      vi.stubEnv("APP_ENV", "staging");
      vi.stubEnv("NODE_ENV", "test");
      await prisma.auditEvent.deleteMany({
        where: { entityId: actors.agent.id, action: "agent.access_override" },
      });
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
      expect((await getChecklistShare(actors.owner, matter.id)).active).toBe(
        false,
      );
      const agreement = await prisma.agreement.create({
        data: {
          userId: actors.agent.id,
          version: "synthetic",
          status: "approved",
        },
      });
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
      await prisma.agreement.update({
        where: { id: agreement.id },
        data: { documentId: "synthetic-signed-agreement" },
      });
      expect((await getPublicChecklist(token)).matter.id).toBe(matter.id);
      await prisma.agreement.update({
        where: { id: agreement.id },
        data: { status: "revoked" },
      });
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
      const override = await prisma.auditEvent.create({
        data: {
          actorId: actors.owner.id,
          entityType: "User",
          entityId: actors.agent.id,
          action: "agent.access_override",
          details: {},
        },
      });
      expect((await getPublicChecklist(token)).matter.id).toBe(matter.id);
      await prisma.auditEvent.delete({ where: { id: override.id } });
      vi.stubEnv("APP_ENV", "local");
      expect((await getPublicChecklist(token)).matter.id).toBe(matter.id);
      vi.stubEnv("NODE_ENV", "production");
      await expect(getPublicChecklist(token)).rejects.toMatchObject({
        status: 404,
      });
      const ownerToken = tokenFrom(
        await createChecklistShare(actors.owner, matter.id),
      );
      await prisma.user.update({
        where: { id: actors.owner.id },
        data: { twoFactorEnabled: false },
      });
      expect((await getPublicChecklist(ownerToken)).matter.id).toBe(matter.id);
    } finally {
      vi.unstubAllEnvs();
      await prisma.user.update({
        where: { id: actors.owner.id },
        data: { twoFactorEnabled: true },
      });
      await prisma.auditEvent.create({
        data: {
          actorId: actors.owner.id,
          entityType: "User",
          entityId: actors.agent.id,
          action: "agent.access_override",
          details: {},
        },
      });
    }
  });

  it("keeps canonical order across coordinator, agent, authenticated client and public projections", async () => {
    const matter = await fixture();
    const token = tokenFrom(
      await createChecklistShare(actors.owner, matter.id),
    );
    const reversed = matter.tasks.map((task) => task.id).reverse();
    const changed = await reorderTasks(actors.owner, matter.id, {
      expectedRevision: matter.revision,
      taskIds: reversed,
    });
    expect(changed.revision).toBe(matter.revision + 1);
    expect(
      (await getMatter(actors.owner, matter.id)).tasks.map((t) => t.id),
    ).toEqual(reversed);
    const sharedIds = matter.tasks
      .filter((task) => task.visibility === "client")
      .map((task) => task.id)
      .reverse();
    expect((await getPublicChecklist(token)).tasks.map((t) => t.id)).toEqual(
      sharedIds,
    );
    expect(
      (await getMatter(actors.client, matter.id)).tasks.map((t) => t.id),
    ).toEqual(sharedIds);
    expect(
      (await listMatters(actors.client))
        .find((m) => m.id === matter.id)!
        .tasks.map((t) => t.id),
    ).toEqual(sharedIds);
    expect(
      (await getMatter(actors.agent, matter.id)).tasks.map((t) => t.id),
    ).toEqual(
      reversed.filter(
        (id) =>
          matter.tasks.find((t) => t.id === id)?.visibility !== "coordinator",
      ),
    );
    await expect(
      reorderTasks(actors.owner, matter.id, {
        expectedRevision: matter.revision,
        taskIds: reversed,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      reorderTasks(actors.owner, matter.id, {
        expectedRevision: changed.revision,
        taskIds: reversed.slice(1),
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      reorderTasks(actors.owner, matter.id, {
        expectedRevision: changed.revision,
        taskIds: [...reversed.slice(1), "other-matter-task"],
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      reorderTasks(actors.agent, matter.id, {
        expectedRevision: changed.revision,
        taskIds: reversed,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("moves PATCH position transactionally and invalidates stale sibling revisions", async () => {
    const matter = await fixture();
    const last = matter.tasks.at(-1)!;
    await updateTask(actors.owner, matter.id, last.id, {
      expectedRevision: last.revision,
      position: 0,
    });
    const updated = await getMatter(actors.owner, matter.id);
    expect(updated.tasks.map((task) => task.id)).toEqual([
      last.id,
      ...matter.tasks.slice(0, -1).map((task) => task.id),
    ]);
    expect(updated.tasks.map((task) => task.position)).toEqual([0, 1, 2, 3]);
    await expect(
      updateTask(actors.owner, matter.id, matter.tasks[0].id, {
        expectedRevision: matter.tasks[0].revision,
        status: "completed",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("backfills newly created workflow order and appends tasks after it", async () => {
    const matter = await createMatter(actors.owner, {
      title: "Synthetic initial order",
      propertyAddress: "456 Synthetic Lane",
      side: "buyer",
      packageCode: "essentials",
    });
    matterIds.push(matter.id);
    const ordered = await getMatter(actors.owner, matter.id);
    expect(ordered.tasks.map((task) => task.position)).toEqual(
      ordered.tasks.map((_, i) => i),
    );
    const added = await addTask(actors.owner, matter.id, {
      title: "Last item",
    });
    expect(added.position).toBe(ordered.tasks.length);
  });

  it("serves a read-only Bearer endpoint with generic failures and privacy headers on success/errors", async () => {
    const matter = await fixture();
    const share = await request(app)
      .post(`/api/v1/matters/${matter.id}/checklist-share`)
      .set("x-synthetic-actor", "owner")
      .send({});
    expect(share.status).toBe(201);
    const token = tokenFrom(share.body);
    const ok = await request(app)
      .get("/api/public/checklist")
      .set("Authorization", `Bearer ${token}`);
    const bad = await request(app)
      .get("/api/public/checklist")
      .set("Authorization", `Bearer ${"x".repeat(43)}`);
    const missing = await request(app).get("/api/public/checklist");
    const forbidden = await request(app)
      .get(`/api/v1/matters/${matter.id}/checklist-share`)
      .set("x-synthetic-actor", "client");
    expect(ok.status).toBe(200);
    expect(bad.status).toBe(404);
    expect(bad.body).toEqual(missing.body);
    expect(forbidden.status).toBe(403);
    for (const response of [share, ok, bad, missing, forbidden]) {
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.headers["x-robots-tag"]).toContain("noindex");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    }
    for (const verb of ["post", "patch", "delete"] as const)
      expect(
        (
          await request(app)
            [verb]("/api/public/checklist")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "completed" })
        ).status,
      ).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/v1/matters/${matter.id}/tasks/${matter.tasks[1].id}`)
          .set("Authorization", `Bearer ${token}`)
          .send({ expectedRevision: 1, status: "completed" })
      ).status,
    ).toBe(401);
    expect(
      (await request(app).get(`/api/public/checklist?token=${token}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get(`/api/public/checklist/${token}`)).status,
    ).toBe(404);
    expect((await getPublicChecklist(token)).tasks[0].status).toBe("pending");
  });

  it("serves the same canonical client timeline and selected files to authenticated and bearer clients", async () => {
    const matter = await fixture();
    await prisma.document.updateMany({
      where: { matterId: matter.id },
      data: {
        visibility: "coordinator",
        shareWithAgent: false,
        shareWithClient: false,
      },
    });
    await prisma.matter.update({
      where: { id: matter.id },
      data: { checklistVersion: 1 },
    });
    await prisma.task.createMany({
      data: [
        {
          matterId: matter.id,
          stepKey: "closing",
          title: "Closing",
          visibility: "client",
          dueDate: "2027-01-09",
          position: 2,
          details: {
            scheduled: true,
            appointmentPlace: "Synthetic title office",
            note: "PRIVATE-CLOSING-NOTE",
          },
        },
        {
          matterId: matter.id,
          stepKey: "inspections",
          title: "Inspections",
          visibility: "client",
          position: 1,
          details: {
            scheduled: true,
            appointmentPlace: "Client-visible inspection place",
            note: "AGENT-NOTE",
            showNoteToAgent: true,
          },
        },
        {
          matterId: matter.id,
          stepKey: "title_commitment",
          title: "Not needed",
          visibility: "client",
          status: "not_applicable",
          position: 0,
          details: {},
        },
      ],
    });
    await prisma.matterContact.createMany({
      data: [
        {
          matterId: matter.id,
          role: "title_rep",
          name: "Client-visible title rep",
          shareWithClient: true,
        },
        {
          matterId: matter.id,
          role: "co_op_agent",
          name: "AGENT-ONLY-CONTACT",
          shareWithAgent: true,
        },
      ],
    });
    const bytes = Buffer.from("Synthetic document bytes");
    const clientFile = await prisma.document.create({
      data: {
        matterId: matter.id,
        name: "client-only.pdf",
        createdById: actors.owner.id,
        mimeType: "application/pdf",
        shareWithAgent: false,
        shareWithClient: true,
        visibility: "coordinator",
        versions: {
          create: {
            objectKey: "synthetic/" + randomUUID(),
            version: 1,
            size: bytes.length,
            checksum: createHash("sha256").update(bytes).digest("hex"),
          },
        },
      },
    });
    const agentFile = await prisma.document.create({
      data: {
        matterId: matter.id,
        name: "AGENT-ONLY-FILE",
        createdById: actors.owner.id,
        mimeType: "application/pdf",
        shareWithAgent: true,
        shareWithClient: false,
        visibility: "agent",
      },
    });
    const share = await createChecklistShare(actors.owner, matter.id);
    const token = tokenFrom(share);
    const bearer = await getPublicChecklist(token);
    const client = await getMatter(actors.client, matter.id);
    const agent = await getMatter(actors.agent, matter.id);
    expect(client.tasks).toEqual(bearer.tasks);
    expect(client.documents).toEqual([
      expect.objectContaining({ id: clientFile.id }),
    ]);
    expect(bearer).toMatchObject({
      documents: [expect.objectContaining({ id: clientFile.id })],
      people: [expect.objectContaining({ name: "Client-visible title rep" })],
    });
    expect(bearer.tasks.map((task) => task.title)).toEqual([
      "Home Inspections",
      "Closing",
    ]);
    expect(JSON.stringify(bearer)).not.toMatch(
      /AGENT-|PRIVATE-CLOSING|objectKey/,
    );
    expect(agent.tasks.map((task) => task.title)).toEqual([
      "Not needed",
      "Inspections",
      "Closing",
    ]);
    expect(agent.tasks[1]).toHaveProperty("note", "AGENT-NOTE");
    expect(agent.tasks[2]).not.toHaveProperty("note");
    expect(agent.documents).toEqual([
      expect.objectContaining({ id: agentFile.id }),
    ]);

    let reads = 0;
    const server = express();
    server.use(
      "/public",
      createPublicChecklistRouter(async () => {
        reads++;
        if (reads === 2) await revokeChecklistShare(actors.owner, matter.id);
        return bytes;
      }),
    );
    server.use(
      (
        error: HttpError,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(error.status || 500).json(sanitizeError(error));
      },
    );
    const read = (id: string) =>
      request(server)
        .get(`/public/documents/${id}/download`)
        .set("Authorization", `Bearer ${token}`);
    expect((await read(agentFile.id)).status).toBe(404);
    const shared = await read(clientFile.id);
    expect(shared.status).toBe(200);
    expect(shared.body).toEqual(bytes);
    expect(shared.headers["cache-control"]).toContain("no-store");
    expect((await read(clientFile.id)).status).toBe(404);
    expect(reads).toBe(2);
  });
});

import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { registerTemplateBackupRoutes } from "../src/template-backup";
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import { createCommunicationsService } from "../src/service";
it("captures every original template field, revision and group in a downloadable JSON file without changing any template row", async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const schema = "backup_" + randomUUID().replaceAll("-", "");
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(
      'CREATE TABLE "CommunicationTemplate" (LIKE public."CommunicationTemplate" INCLUDING ALL)',
    );
    for (const [i, group, side, active] of [
      [1, "buyer_ctc", "buyer", true],
      [2, "buyer_compliance", "buyer", true],
      [3, "seller_ctc", "seller", true],
      [4, "seller_compliance", "seller", true],
      [5, null, "both", false],
    ] as const)
      await client.query(
        'INSERT INTO "CommunicationTemplate" (id,name,side,phase,subject,body,"serviceGroup",active,"recipientGroup","recipientRoles","linkedStepKey",position,"hideNotNeededLines","bodyFormat",revision,"createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)',
        [
          String(i),
          "Exact " + i,
          side,
          "closing",
          "Original subject",
          "<table>\n  Exact body & spacing\n</table>",
          group,
          active,
          "compliance",
          JSON.stringify(["my_agent", "title_rep"]),
          "closing",
          i,
          true,
          "html",
          i,
          "2026-12-01T12:30:00.000Z",
        ],
      );
    const before = (
      await client.query('SELECT * FROM "CommunicationTemplate" ORDER BY id')
    ).rows;
    await client.query(
      readFileSync(
        "packages/db/prisma/migrations/20261207020000_template_group_backup/migration.sql",
        "utf8",
      ),
    );
    const after = (
      await client.query('SELECT * FROM "CommunicationTemplate" ORDER BY id')
    ).rows;
    expect(after).toEqual(before);
    const artifact = (await client.query('SELECT * FROM "TemplateGroupBackup"'))
        .rows[0],
      backup = JSON.parse(artifact.content);
    expect(artifact.filename).toMatch(/\.json$/);
    expect(backup.templates).toEqual(
      before.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    );
    expect(backup.templates).toHaveLength(5);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
it("makes both historical buyer groups available to every buyer service, with no template edits or duplicates", async () => {
  const id = "groups-" + randomUUID(),
    actor: Principal = {
      id,
      name: "Synthetic",
      email: id + "@example.test",
      role: "coordinator",
      sessionId: id,
    };
  const ids: string[] = [],
    templateIds: string[] = [];
  const service = createCommunicationsService();
  try {
    for (const group of ["buyer_ctc", "buyer_compliance"]) {
      const t = await prisma.communicationTemplate.create({
        data: {
          name: id + group,
          side: "buyer",
          serviceGroup: group,
          phase: "closing",
          subject: "Exact subject",
          body: "Exact body",
          recipientGroup: "compliance",
          recipientRoles: ["my_agent"],
          position: 7,
        },
      });
      templateIds.push(t.id);
    }
    const before = await prisma.communicationTemplate.findMany({
      where: { id: { in: templateIds } },
      orderBy: { id: "asc" },
    });
    for (const [business, packageCode] of [
      ["weatherly", "essentials"],
      ["weatherly", "complete"],
      ["hto", "hto_included"],
    ] as const) {
      const m = await prisma.matter.create({
        data: {
          title: "Synthetic",
          propertyAddress: "1 Synthetic Lane",
          side: "buyer",
          business,
          packageCode,
          stage: "under_contract",
          checklistVersion: 1,
          details: { fileReview: { status: "confirmed" } },
        },
      });
      ids.push(m.id);
      for (const templateId of templateIds)
        await expect(
          service.renderTemplate(actor, templateId, { matterId: m.id }),
        ).resolves.toMatchObject({ templateId });
    }
    expect(
      await prisma.communicationTemplate.findMany({
        where: { id: { in: templateIds } },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);
  } finally {
    await prisma.emailWork.deleteMany({ where: { matterId: { in: ids } } });
    await prisma.matter.deleteMany({ where: { id: { in: ids } } });
    await prisma.communicationTemplate.deleteMany({
      where: { id: { in: templateIds } },
    });
    await prisma.auditEvent.deleteMany({ where: { actorId: id } });
  }
});

it("keeps the complete template backup private to coordinators", async () => {
  for (const role of ["agent", "client"] as const) {
    const app = express();
    app.use((req, _res, next) => {
      req.principal = {
        id: "synthetic",
        name: "Synthetic",
        email: "synthetic@example.test",
        sessionId: "synthetic",
        role,
      };
      next();
    });
    const router = express.Router();
    registerTemplateBackupRoutes(router);
    app.use(router);
    app.use(((error, _req, res, _next) =>
      res
        .status(error.status || 500)
        .json({ code: error.code })) as ErrorRequestHandler);
    for (const path of [
      "/template-group-backup",
      "/template-group-backup/download",
    ])
      await request(app).get(path).expect(403, { code: "FORBIDDEN" });
  }
});

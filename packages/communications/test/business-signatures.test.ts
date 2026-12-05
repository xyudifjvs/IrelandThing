import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import {
  saveMergeSettings,
  mergeFieldConfiguration,
} from "../src/field-sources";
import { mergeFields } from "../src/merge-fields";
import { createCommunicationsService } from "../src/service";
import {
  renderEmailFields,
  validateAuthoredMergeFields,
} from "../src/render-email-fields";
import { renderAgentInvitation } from "../src/agent-invitation-template";
import { businessSignature } from "../src/business-signature";
import {
  sanitizeSignatureHtml,
  signatureBlock,
  expandSignatureBlocks,
  signaturePlainText,
} from "../src/signature-html";
import {
  emailHtmlText,
  emailMimeContent,
  sanitizeEmailHtml,
} from "../src/email-html";

const migration = readFileSync(
  "packages/db/prisma/migrations/20261205020000_business_html_signatures/migration.sql",
  "utf8",
);
const supplied = readFileSync(
  "packages/communications/test/fixtures/weatherly-signature.html",
  "utf8",
);
const hto =
  '<table bgcolor="#eee"><tr><td>HTO coordinator<br><a href="mailto:office@hometeamohio.com">office@hometeamohio.com</a></td></tr></table>';
const key = `signature-${randomUUID()}`;
const actor: Principal = {
  id: key,
  name: "Synthetic coordinator",
  email: `${key}@example.test`,
  role: "coordinator",
  sessionId: "fixture",
};
const service = createCommunicationsService({
  config: { enabled: false, outboundEnabled: false },
  fetch: async () => {
    throw Error("No network or sending permitted in this test");
  },
});
const files: string[] = [];
let templateId = "";
beforeAll(async () => {
  await prisma.user.create({
    data: {
      id: key,
      email: actor.email,
      name: actor.name,
      role: "coordinator",
    },
  });
  for (const business of ["weatherly", "hto"] as const) {
    const row = await prisma.matter.create({
      data: {
        title: `Synthetic ${business}`,
        propertyAddress: `1 Synthetic ${business} Lane`,
        side: "buyer",
        packageCode: "ctc",
        business,
        details: { fileReview: { status: "confirmed", confirmedById: key } },
      },
    });
    files.push(row.id);
  }
});
afterAll(async () => {
  await prisma.emailDraft.deleteMany({ where: { matterId: { in: files } } });
  await prisma.emailWork.deleteMany({ where: { matterId: { in: files } } });
  await prisma.communicationTemplate.deleteMany({
    where: { id: templateId || "none" },
  });
  await prisma.auditEvent.deleteMany({ where: { actorId: key } });
  await prisma.matter.deleteMany({ where: { id: { in: files } } });
  await prisma.mergeFieldSettings.deleteMany({ where: { ownerId: key } });
  await prisma.user.deleteMany({ where: { id: key } });
});

it("preserves every byte of the supplied layout through storage sanitizing and transport, with readable text", () => {
  expect(sanitizeSignatureHtml(supplied)).toBe(supplied);
  const block = signatureBlock(supplied);
  expect(expandSignatureBlocks(sanitizeEmailHtml(block))).toBe(supplied);
  const mime = emailMimeContent(
    `<p>Keep this wording</p><ul><li>Keep bullets</li></ul>${block}`,
    "html",
  );
  expect(mime.html).toContain(supplied);
  expect(mime.html).not.toContain("weatherly-signature");
  expect(mime.text).toContain("• Keep bullets");
  for (const value of [
    "Ireland Weatherly",
    "Founder, Weatherly Transaction Co.",
    "(419) 366-5265",
    "ireland@weatherlytc.com",
    "www.weatherlytc.com",
  ])
    expect(mime.text).toContain(value);
  expect(mime.text).not.toContain("<table");
  expect(signaturePlainText(supplied)).not.toContain("[Signature]");
});
it.each([
  "<script>alert(1)</script><p>Safe</p>",
  '<img src="javascript:alert(1)" ONERROR="alert(1)"><p>Safe</p>',
  '<a href="jav&#x61;script:alert(1)" onclick="run()">Safe</a>',
  '<td style="width:expression(alert(1))">Safe</td>',
  '<div style="behavior:url(code.htc)">Safe</div>',
  '<div style="background:url(jav\\61script:alert(1))">Safe</div>',
  '<iframe srcdoc="<script>run()</script>"></iframe><p>Safe</p>',
  '<svg><a xlink:href="javascript:run()">bad</a></svg><p>Safe</p>',
  "<math><mtext><img src=x onerror=run()></mtext></math><p>Safe</p>",
  '<object data="https://example.test/code"></object><form action="https://example.test"><input autofocus onfocus=run()></form><p>Safe</p>',
])(
  "removes executable content without weakening the normal email sanitizer: %s",
  (value) => {
    const safe = sanitizeSignatureHtml(value);
    expect(safe).toContain("Safe");
    expect(safe).not.toMatch(
      /<script|onerror|onclick|onfocus|javascript|expression|behavior:|<iframe|<svg|<math|<form|<object/i,
    );
    expect(sanitizeSignatureHtml(safe)).toBe(safe);
  },
);
it("saves independent business signatures, keeps the field code, and selects from file business for templates and authored email", async () => {
  const saved = await saveMergeSettings(actor, {
    name: "Shared coordinator name",
    signature: supplied,
    signatureFormat: "html",
    signatureMode: "html",
    htoSignature: hto,
    htoSignatureFormat: "html",
    htoSignatureMode: "html",
    reviewLink: "https://example.test/review",
    expectedRevision: null,
  });
  expect(saved.signature).toBe(supplied);
  const configured = await mergeFieldConfiguration(actor);
  expect(configured.settings).toMatchObject({
    signature: supplied,
    signatureMode: "html",
    htoSignature: hto,
    reviewLink: "https://example.test/review",
  });
  const template = await service.saveTemplate(actor, {
    name: key,
    side: "buyer",
    phase: "contract",
    subject: "File update",
    body: "Keep my template wording.\n\n{{tc_signature}}",
    bodyFormat: "plain",
  });
  templateId = template.id;
  for (const [index, signature] of [supplied, hto].entries()) {
    const fields = await mergeFields(actor, files[index]);
    const resolved = fields.find((f) => f.key === "tc_signature")!;
    expect(resolved.htmlValue).toBe(signature);
    expect(resolved.preserveSignatureHtml).toBe(true);
    const rendered = await service.renderInDb(actor, template.id, {
      matterId: files[index],
    });
    expect(rendered.bodyFormat).toBe("html");
    expect(emailMimeContent(rendered.body, rendered.bodyFormat).html).toContain(
      signature,
    );
    expect(emailHtmlText(rendered.body)).toContain("Keep my template wording.");
    const authored = await renderEmailFields(
      actor,
      files[index],
      "File update",
      "Keep authored wording.\n{{tc_signature}}",
    );
    expect(authored.bodyFormat).toBe("html");
    expect(emailMimeContent(authored.body, authored.bodyFormat).html).toContain(
      signature,
    );
    const draft = await service.createDraft(actor, {
      matterId: files[index],
      to: [],
      cc: [],
      subject: "File update",
      body: "Keep authored wording.\n{{tc_signature}}",
      bodyFormat: "plain",
      attachmentIds: [],
      saveForLater: true,
    });
    expect(draft.bodyFormat).toBe("html");
    await validateAuthoredMergeFields(actor, draft);
  }
  expect(
    (
      await prisma.communicationTemplate.findUniqueOrThrow({
        where: { id: template.id },
      })
    ).body,
  ).toBe(template.body);
  expect(businessSignature(saved, null).value).toBe(supplied);
  const oldClient = await saveMergeSettings(actor, {
    name: saved.name,
    signature: supplied,
    signatureFormat: "html",
    reviewLink: saved.reviewLink,
    expectedRevision: saved.revision,
  });
  expect(oldClient.htoSignature).toBe(hto);
  expect(oldClient.signatureMode).toBe("html");
  await expect(
    saveMergeSettings(
      { ...actor, role: "agent" },
      { ...saved, expectedRevision: oldClient.revision },
    ),
  ).rejects.toMatchObject({ status: 403 });
});
it("keeps designed HTML in the existing invitation signature slot and includes a plain-text fallback", () => {
  const result = renderAgentInvitation({
    url: "https://example.test/invite?token=synthetic",
    name: "Synthetic Agent",
    signature: signaturePlainText(supplied),
    signatureHtml: supplied,
  });
  expect(result.html).toContain(supplied);
  expect(result.text).toContain("ireland@weatherlytc.com");
  expect(result.text).not.toContain("<table");
});
it("upgrades historical settings without losing either business's old signature or changing name, review link or templates", async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    const schema = `sig_${randomUUID().replaceAll("-", "")}`;
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(
      'CREATE TABLE "User" (id TEXT, name TEXT, email TEXT, role TEXT)',
    );
    await client.query(
      'CREATE TABLE "MergeFieldSettings" ("ownerId" TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT \'\', signature TEXT NOT NULL DEFAULT \'\', "signatureFormat" TEXT NOT NULL DEFAULT \'plain\', "reviewLink" TEXT NOT NULL DEFAULT \'\', revision INT NOT NULL DEFAULT 1, "updatedAt" TIMESTAMP NOT NULL)',
    );
    await client.query(
      `INSERT INTO "User" VALUES ('owner', 'Account name', 'Ireland@weatherlytc.com', 'coordinator'), ('other', 'Other', 'other@example.test', 'coordinator')`,
    );
    await client.query(
      `INSERT INTO "MergeFieldSettings" VALUES ('owner','Keep settings name','Original signature','plain','https://example.test/keep-review',4,NOW()), ('other','Other','Other signature','plain','',1,NOW())`,
    );
    await client.query(migration);
    const owner = (
      await client.query(
        `SELECT * FROM "MergeFieldSettings" WHERE "ownerId"='owner'`,
      )
    ).rows[0];
    expect(owner).toMatchObject({
      name: "Keep settings name",
      signature: "Original signature",
      signatureFormat: "plain",
      signatureMode: "editor",
      htoSignature: "Original signature",
      htoSignatureFormat: "plain",
      reviewLink: "https://example.test/keep-review",
      revision: 4,
    });
    expect(
      (
        await client.query(
          `SELECT signature FROM "MergeFieldSignatureBackup" WHERE "ownerId"='owner'`,
        )
      ).rows[0].signature,
    ).toBe("Original signature");
    expect(
      (
        await client.query(
          `SELECT signature FROM "MergeFieldSettings" WHERE "ownerId"='other'`,
        )
      ).rows[0].signature,
    ).toBe("Other signature");
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});

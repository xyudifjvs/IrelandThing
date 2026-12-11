import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "@weatherly/db";
import { type Principal, sanitizeError } from "../src/index";
import { serviceSettings, intakeWithoutGifts } from "../src/service-settings";
import { createServiceSettingsRouter } from "../../../apps/api/src/service-settings";
import { completedReference } from "../../intake/test/reference-fixture";
import { submitIntake } from "../../intake/src/submission";
import { getMatter } from "../../matters/src/projections/matters";
import { recordIntakeGift } from "../../billing/src/records";
import { quoteGift, fulfillGift } from "../../billing/src/operations";
import { createCheckout } from "../../billing/src/checkout";
import { resumeAccountPayment } from "../../billing/src/account";
import { serviceLevelsBody } from "../../../apps/web/app/(marketing)/_components/service-levels";
import { completeSite } from "../../../apps/web/app/(marketing)/_components/complete-site-reference";
import { intakeOfferingHtml } from "../../../apps/web/app/(portal)/portal/_components/gift-offering";
import { referenceTemplates } from "../../../apps/web/app/(portal)/portal/_components/reference-templates";
const prefix = `launch-${randomUUID()}`;
const coordinator: Principal = {
  id: prefix,
  role: "coordinator",
  name: "Synthetic",
  email: `${prefix}@example.test`,
  sessionId: prefix,
};
const actors = [
  coordinator,
  ...(["weatherly", "hto"] as const).map((business) => ({
    ...coordinator,
    id: `${prefix}-${business}`,
    email: `${prefix}-${business}@example.test`,
    role: "agent" as const,
    business,
  })),
];
const ids: string[] = [],
  drafts: string[] = [];
let original: Awaited<ReturnType<typeof serviceSettings>>;
let catalogs: Awaited<ReturnType<typeof prisma.catalogItem.findMany>>;
beforeAll(async () => {
  original = await serviceSettings();
  catalogs = await prisma.catalogItem.findMany({
    where: { code: { in: ["essentials", "complete"] } },
  });
  await prisma.serviceSettings.update({
    where: { id: "default" },
    data: { offerClosingGifts: false },
  });
  for (const actor of actors) {
    await prisma.user.create({
      data: {
        id: actor.id,
        email: actor.email,
        name: actor.name,
        role: actor.role,
      },
    });
    if (actor.role === "agent")
      await prisma.rosterAgent.create({
        data: {
          name: actor.name,
          userId: actor.id,
          business: actor.id.endsWith("hto") ? "hto" : "weatherly",
        },
      });
  }
  for (const code of ["essentials", "complete"])
    await prisma.catalogItem.upsert({
      where: { code },
      create: {
        code,
        name: code,
        priceCents: code === "complete" ? 51500 : 42500,
        approved: true,
      },
      update: { approved: true },
    });
});
afterAll(async () => {
  await prisma.serviceSettings.update({
    where: { id: "default" },
    data: {
      offerClosingGifts: original.offerClosingGifts,
      weatherlyBusinessEmail: original.weatherlyBusinessEmail,
      htoBusinessEmail: original.htoBusinessEmail,
      revision: original.revision,
    },
  });
  const receipts = await prisma.intakeSubmission.findMany({
    where: { draftId: { in: drafts } },
    select: { id: true },
  });
  await prisma.outboxJob.deleteMany({
    where: {
      idempotencyKey: {
        in: receipts.flatMap(({ id }) => [
          `intake-submitted:${id}`,
          `intake-received:${id}`,
        ]),
      },
    },
  });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: actors.map((a) => a.id) } },
  });
  await prisma.intakeSubmission.deleteMany({
    where: { draftId: { in: drafts } },
  });
  await prisma.intakeDraft.deleteMany({ where: { id: { in: drafts } } });
  await prisma.matter.deleteMany({ where: { id: { in: ids } } });
  await prisma.rosterAgent.deleteMany({
    where: { userId: { in: actors.map((a) => a.id) } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: actors.map((a) => a.id) } },
  });
  for (const code of ["essentials", "complete"]) {
    const old = catalogs.find((c) => c.code === code);
    if (old)
      await prisma.catalogItem.update({
        where: { code },
        data: { approved: old.approved },
      });
    else await prisma.catalogItem.delete({ where: { code } });
  }
});
it("starts gifts off, retains the source cards, and leaves the two existing service cards unchanged", () => {
  const page = Object.values(completeSite).find((p) =>
    p.body.includes(">Closing Gift Concierge</h2>"),
  )!;
  const off = serviceLevelsBody(page.body, false);
  expect(off).toContain("More ways I can help");
  expect(off).toContain(
    "Curated closing gifts, with ordering and delivery handled for you so your gift is ready on closing day.",
  );
  expect(off).not.toContain("$60");
  expect(off).not.toContain("SEE FULL CLOSING GIFT DETAILS");
  const unchanged = page.body.slice(
    0,
    page.body.lastIndexOf(
      '<div style="background: #FFFFFF;',
      page.body.indexOf(">Closing Gift Concierge</h2>"),
    ),
  );
  expect(off.startsWith(unchanged)).toBe(true);
  expect(serviceLevelsBody(page.body, true)).toBe(page.body);
  for (const html of Object.values(referenceTemplates)) {
    expect(intakeOfferingHtml(html, false)).not.toMatch(
      /name="(?:gift|tier|giftOpt|giftAgree)"|Gift total|Pay for closing gift/,
    );
    expect(intakeOfferingHtml(html, false)).not.toMatch(/closing gift|Notes & gift/i);
    expect(intakeOfferingHtml(html, true)).toBe(html);
  }
});
it("normalizes only the new submission copy, preserving saved gift answers", () => {
  const saved = {
    gift: { requested: true, tier: "classic" },
    referenceIntake: {
      fields: { gift: "yes", tier: "Classic", giftAgree: true, notes: "Keep" },
    },
  };
  expect(intakeWithoutGifts(saved)).toEqual({
    gift: { requested: false },
    referenceIntake: { fields: { notes: "Keep" } },
  });
  expect(saved.gift.requested).toBe(true);
  expect(saved.referenceIntake.fields.gift).toBe("yes");
});
for (const business of ["weatherly", "hto"] as const)
  for (const side of ["buyer", "seller"] as const)
    for (const compliance of [false, true])
      it(`suppresses gift selection and work for ${business}/${side}/${compliance ? "compliance" : "coordination"}`, async () => {
        const actor = actors.find((a) => a.id === `${prefix}-${business}`)!;
        const reference = completedReference(
          `${side}${compliance ? "-compliance" : ""}`,
        );
        reference.fields = {
          ...reference.fields,
          gift: "yes",
          tier: "Classic",
          giftOpt: "Gift Option 1",
          giftAgree: false,
        };
        const doc = await prisma.document.create({
          data: {
            name: "Synthetic contract.pdf",
            mimeType: "application/pdf",
            createdById: actor.id,
            versions: {
              create: {
                objectKey: randomUUID(),
                checksum: "a".repeat(64),
                size: 100,
                version: 1,
              },
            },
          },
        });
        reference.uploads.contractDocs = [doc.id];
        const payload = {
          packageCode: compliance ? "complete" : "essentials",
          side,
          purchaseType: "cash",
          contractSource: "upload",
          documentIds: [doc.id],
          clients: [],
          directContact: "copy_agent",
          title: { choice: "have" },
          hoa: "none",
          gift: { requested: true, tier: "classic" },
          referenceIntake: reference,
        };
        const draft = await prisma.intakeDraft.create({
          data: { userId: actor.id, payload },
        });
        drafts.push(draft.id);
        const input = { expectedRevision: 1, idempotencyKey: randomUUID() };
        const result = await submitIntake(actor, draft.id, input);
        ids.push(result.matter.id);
        expect(result.submission.snapshot).toMatchObject({
          gift: { requested: false }, complianceIncluded: business === "weatherly" || compliance,
        });
        expect(
          (
            await prisma.intakeDraft.findUniqueOrThrow({
              where: { id: draft.id },
            })
          ).payload,
        ).toMatchObject({ gift: { requested: true } });
        expect(
          await prisma.task.count({
            where: { matterId: result.matter.id, kind: "gift" },
          }),
        ).toBe(0);
        await recordIntakeGift(result.matter.id, result.submission.id);
        expect(
          await prisma.giftOrder.count({
            where: { matterId: result.matter.id },
          }),
        ).toBe(0);
        expect(
          (await submitIntake(actor, draft.id, input)).submission.snapshot,
        ).toEqual(result.submission.snapshot);
      });
it("retains historical gifts and blocks new quoting, ordering and checkout before contacting Stripe", async () => {
  const matter = await prisma.matter.create({
    data: {
      title: "Historical gift",
      propertyAddress: "1 Synthetic Lane",
      side: "buyer",
      business: "weatherly",
      packageCode: "complete",
      details: { gift: { requested: true, tier: "classic" } },
    },
  });
  ids.push(matter.id);
  const gift = await prisma.giftOrder.create({
    data: {
      matterId: matter.id,
      selection: { requested: true },
      status: "awaiting_catalog",
    },
  });
  const provider = vi.fn();
  await expect(
    quoteGift(coordinator, gift.id, {
      revision: 1,
      description: "Synthetic",
      amountCents: 6000,
      policy: "Synthetic",
      confirmedWithPayer: true,
    }),
  ).rejects.toMatchObject({ code: "GIFTS_NOT_OFFERED" });
  await expect(
    createCheckout(
      coordinator,
      {
        matterId: matter.id,
        kind: "gift",
        giftOrderId: gift.id,
        idempotencyKey: randomUUID(),
      },
      provider,
    ),
  ).rejects.toMatchObject({ code: "GIFTS_NOT_OFFERED" });
  await expect(
    fulfillGift(
      coordinator,
      gift.id,
      { revision: 1, status: "ordered", note: "Synthetic" },
      provider,
    ),
  ).rejects.toMatchObject({ code: "GIFTS_NOT_OFFERED" });
  const order = await prisma.paymentOrder.create({
    data: {
      matterId: matter.id,
      createdById: coordinator.id,
      idempotencyKey: randomUUID(),
      kind: "gift",
      amountCents: 6000,
      snapshot: {},
      status: "pending",
    },
  });
  await expect(
    resumeAccountPayment(coordinator, order.id, provider),
  ).rejects.toMatchObject({ code: "GIFTS_NOT_OFFERED" });
  expect(provider).not.toHaveBeenCalled();
  expect(
    (await prisma.matter.findUniqueOrThrow({ where: { id: matter.id } }))
      .details,
  ).toMatchObject({ gift: { requested: true, tier: "classic" } });
  expect(
    (await prisma.giftOrder.findUniqueOrThrow({ where: { id: gift.id } }))
      .selection,
  ).toEqual({ requested: true });
  await prisma.giftOrder.delete({ where: { id: gift.id } });
  await prisma.paymentOrder.delete({ where: { id: order.id } });
});
it("uses editable business note addresses and compliance status on agents only, with coordinator-only revisioned settings", async () => {
  const app = express();
  app.use(express.json());
  let actor = coordinator;
  app.use((req, _res, next) => {
    req.principal = actor;
    next();
  });
  app.use(createServiceSettingsRouter());
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) =>
      res
        .status((error as { status?: number }).status ?? 500)
        .json(sanitizeError(error)),
  );
  const settings = await serviceSettings();
  const changed = await request(app)
    .patch("/")
    .send({
      revision: settings.revision,
      offerClosingGifts: false,
      weatherlyBusinessEmail: "new-weatherly@example.test",
      htoBusinessEmail: "new-hto@example.test",
    });
  expect(changed.status).toBe(200);
  const stale = await request(app)
    .patch("/")
    .send({
      revision: settings.revision,
      offerClosingGifts: true,
      weatherlyBusinessEmail: "bad@example.test",
      htoBusinessEmail: "bad@example.test",
    });
  expect(stale.status).toBe(409);
  for (const business of ["weatherly", "hto"] as const)
    for (const compliance of [false, true]) {
      const agent = actors.find((a) => a.id === `${prefix}-${business}`)!;
      const file = await prisma.matter.create({
        data: {
          title: "Synthetic note",
          propertyAddress: "1 Synthetic Lane",
          agentId: agent.id,
          side: "buyer",
          business,
          packageCode:
            business === "hto"
              ? "hto_included"
              : compliance
                ? "complete"
                : "essentials",
          checklistVersion: 1,
          details: {
            fileReview: { status: "confirmed" },
            referenceIntake: {
              variant: compliance ? "buyer-compliance" : "buyer",
            },
          },
        },
      });
      ids.push(file.id);
      expect(await getMatter(agent, file.id)).toMatchObject({
        businessEmail: `new-${business}@example.test`,
        hasCompliance: compliance,
      });
    }
  actor = actors[1];
  expect((await request(app).patch("/").send(changed.body)).status).toBe(403);
  expect((await request(app).get("/")).status).toBe(403);
});

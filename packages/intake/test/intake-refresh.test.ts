import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@weatherly/db";
import type { Principal } from "@weatherly/platform";
import { referenceCompletionIssues, referenceIntake } from "../src/reference";
import { intakePayload } from "../src/validation";
import {
  deleteIntakeDraft,
  draftFor,
  saveIntakeDraft,
} from "../src/submission";
import { completedReference } from "./reference-fixture";
import { normalizeReference } from "../../../apps/web/app/(portal)/portal/_components/reference-model";
import { draftSummary } from "../../../apps/web/app/(portal)/portal/_components/draft-summary";
for (const business of ["weatherly", "hto"] as const)
  for (const side of ["buyer", "seller"] as const)
    for (const compliance of business === "hto" ? [true] : [false, true]) {
      it(`validates the new ${business} ${side} ${compliance ? "compliance" : "plain"} form without gifts`, () => {
        const ref = completedReference(
          (side + (compliance ? "-compliance" : "")) as Parameters<
            typeof completedReference
          >[0],
        );
        ref.version = 2;
        ref.step = 3;
        ref.fields.hasFee = "no";
        ref.fields.emd = "na";
        ref.fields.loopAdded = "after";
        delete ref.fields.gift;
        expect(referenceCompletionIssues(ref, business)).toEqual([]);
        delete ref.fields.loopAdded;
        expect(
          referenceCompletionIssues(ref, business).some(
            (x) => x.field === "loopAdded",
          ),
        ).toBe(business === "weatherly" && compliance);
        ref.fields.hasFee = "yes";
        ref.fields.fee = "";
        expect(
          referenceCompletionIssues(ref, business).some(
            (x) => x.field === "fee",
          ),
        ).toBe(true);
        ref.fields.hasFee = "no";
        ref.fields.b2_name = "Second Client";
        ref.fields.b2_email = "second@example.test";
        ref.fields.b2_phone = "555-0101";
        expect(
          referenceCompletionIssues(ref, business).some(
            (x) => x.field === "married",
          ),
        ).toBe(true);
        ref.fields.married = "yes";
        expect(
          referenceCompletionIssues(ref, business).some(
            (x) => x.field === "buyerRel",
          ),
        ).toBe(false);
        ref.fields.married = "no";
        ref.fields.buyerRel = "other";
        expect(
          referenceCompletionIssues(ref, business).some(
            (x) => x.field === "buyerRelOther",
          ),
        ).toBe(true);
        ref.fields.buyerRelOther = "Business partners";
        expect(referenceIntake.parse(ref).fields.buyerRelOther).toBe(
          "Business partners",
        );
      });
    }
it("clears fees answered No, fixes client contact behavior, and prevents gift requests on refreshed submissions", () => {
  const ref = completedReference("seller-compliance");
  ref.version = 2;
  Object.assign(ref.fields, {
    hasFee: "no",
    fee: "$999",
    policyDotloop: true,
    directContact: "through_agent",
    gift: "yes",
    loopAdded: "yes",
  });
  const value = normalizeReference(ref, "complete");
  expect(value.directContact).toBe("copy_agent");
  expect(value.referenceIntake.fields.fee).toBe("");
  expect(value.priorPolicy).toBe("dotloop_send");
  expect(value.gift).toEqual({ requested: false });
  const parsed = intakePayload.parse({
    ...value,
    directContact: "through_agent",
    gift: { requested: true },
    referenceIntake: {
      ...value.referenceIntake,
      fields: { ...value.referenceIntake.fields, fee: "$999" },
    },
  });
  expect(parsed.directContact).toBe("copy_agent");
  expect(parsed.gift.requested).toBe(false);
  expect(parsed.referenceIntake?.fields.fee).toBe("");
  expect(
    intakePayload.parse({
      ...value,
      referenceIntake: { ...value.referenceIntake, version: 1 },
      directContact: "through_agent",
    }).directContact,
  ).toBe("through_agent");
});
it("names drafts by street, then client surname, then side and keeps their saved step", () => {
  const d = {
    id: "test",
    revision: 1,
    status: "draft",
    createdAt: "2026-12-07T12:00:00Z",
    updatedAt: "2026-12-07T12:00:00Z",
    payload: {
      referenceIntake: {
        variant: "seller-compliance",
        step: 2,
        fields: {
          a_num: "1420",
          a_street: "Maple Grove Ave",
          b1_name: "Dana Smith",
        },
      },
    },
  };
  expect(draftSummary(d)).toMatchObject({
    title: "1420 Maple Grove Ave",
    side: "Seller",
    step: 3,
  });
  delete (d.payload.referenceIntake.fields as Record<string, unknown>).a_num;
  delete (d.payload.referenceIntake.fields as Record<string, unknown>).a_street;
  expect(draftSummary(d).title).toBe("Smith · Seller intake");
  delete (d.payload.referenceIntake.fields as Record<string, unknown>).b1_name;
  expect(draftSummary(d)).toMatchObject({
    title: "New seller intake",
    unnamed: true,
  });
});
it("protects saved drafts by owner, revision and submitted state when deleting", async () => {
  const id = randomUUID(),
    actor: Principal = {
      id: "draft-owner-" + id,
      email: "draft@example.test",
      role: "agent",
      name: "Synthetic",
      sessionId: id,
    };
  const draft = await prisma.intakeDraft.create({
    data: {
      userId: actor.id,
      payload: {
        referenceIntake: { step: 3, fields: { notes: "Saved answer" } },
      },
    },
  });
  try {
    await expect(
      deleteIntakeDraft({ ...actor, id: "outsider" }, draft.id, {
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      deleteIntakeDraft({ ...actor, role: "client" }, draft.id, {
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const saved = await saveIntakeDraft(actor, draft.id, {
      expectedRevision: 1,
      payload: draft.payload,
    });
    await expect(
      deleteIntakeDraft(actor, draft.id, { expectedRevision: 1 }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await draftFor(actor, draft.id)).payload).toEqual({ packageCode: "complete", referenceIntake: { step: 3, fields: { notes: "Saved answer" } } });
    await prisma.intakeDraft.update({
      where: { id: draft.id },
      data: { status: "submitted" },
    });
    await expect(
      deleteIntakeDraft(actor, draft.id, { expectedRevision: saved.revision }),
    ).rejects.toMatchObject({ status: 409 });
    await prisma.intakeDraft.update({
      where: { id: draft.id },
      data: { status: "draft" },
    });
    expect(
      await deleteIntakeDraft(actor, draft.id, {
        expectedRevision: saved.revision,
      }),
    ).toEqual({ deleted: true });
    expect(
      await prisma.intakeDraft.findUnique({ where: { id: draft.id } }),
    ).toBeNull();
  } finally {
    await prisma.intakeDraft.deleteMany({ where: { id: draft.id } });
    await prisma.auditEvent.deleteMany({ where: { actorId: actor.id } });
  }
});

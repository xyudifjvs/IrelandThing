import { prisma, type Prisma } from "@weatherly/db";
import {
  captureRosterLead,
  lockRosterEmail,
  normalizeRosterEmail,
} from "@weatherly/identity/roster";
import { audit, revision } from "@weatherly/matters";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { canArchiveRosterInquiry } from "./roster-read";

const name = z.string().trim().min(1).max(150);
const email = z.email().transform(normalizeRosterEmail);
const phone = z.string().trim().max(60);
const brokerage = z.string().trim().max(250);
const business = z.enum(["hto", "weatherly"]);
const profile = z.object({
  name,
  phone: phone.optional(),
  brokerage: brokerage.optional(),
  team: z.string().trim().max(250).optional(),
  officeAddress: z.string().trim().max(1000).optional(),
  teamLeaderView: z.boolean().optional(),
});
const createInput = profile
  .extend({ email: email.optional(), business })
  .strict()
  .refine((value) => value.business === "hto" || !!value.email, {
    path: ["email"],
    message: "Enter the agent's email.",
  });
const editInput = profile
  .partial()
  .extend({
    expectedRevision: revision,
    business: business.optional(),
    email: email.optional(),
  })
  .strict();
const sentInput = z
  .object({ expectedRevision: revision, sentOn: z.iso.date() })
  .strict();
const revisionInput = z.object({ expectedRevision: revision }).strict();
const archiveInput = revisionInput
  .extend({ confirmed: z.literal(true).optional() })
  .strict();

export async function addRosterAgent(actor: Principal, raw: unknown) {
  assertCoordinator(actor);
  const input = createInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    if (input.email) await lockRosterEmail(tx, input.email);
    const existing =
      input.email &&
      (await tx.rosterAgent.findUnique({
        where: { normalizedEmail: input.email },
        select: { id: true, archivedAt: true },
      }));
    if (existing && existing.archivedAt)
      throw new HttpError(
        409,
        "ROSTER_EMAIL_ARCHIVED",
        "This email belongs to an archived roster entry. Restore it from Archived agents instead of adding it again.",
      );
    if (existing)
      throw new HttpError(
        409,
        "ROSTER_EMAIL_EXISTS",
        "This email already belongs to a roster entry.",
      );
    const user =
      input.email &&
      (await tx.user.findUnique({
        where: { email: input.email },
        select: { id: true, role: true },
      }));
    const row = await tx.rosterAgent.create({
      data: {
        ...input,
        normalizedEmail: input.email,
        ...(user && user.role === "agent" ? { userId: user.id } : {}),
      },
    });
    await audit(tx, actor, "roster.added", "RosterAgent", row.id, null, {
      business: row.business,
    });
    return row;
  });
}

export async function lockRosterAgent(
  tx: Prisma.TransactionClient,
  id: string,
) {
  const initial = await tx.rosterAgent.findUnique({
    where: { id },
    select: { normalizedEmail: true },
  });
  if (initial?.normalizedEmail)
    await lockRosterEmail(tx, initial.normalizedEmail);
  await tx.$queryRaw`SELECT id FROM "RosterAgent" WHERE id = ${id} FOR UPDATE`;
  const row = await tx.rosterAgent.findUnique({ where: { id } });
  if (!row || row.archivedAt)
    throw new HttpError(
      404,
      "ROSTER_AGENT_NOT_FOUND",
      "Agent not found on the roster.",
    );
  return row;
}

function requireRevision(current: number, expected: number) {
  if (current !== expected)
    throw new HttpError(
      409,
      "REVISION_CONFLICT",
      "The agent record changed. Refresh and try again.",
    );
}

export async function updateRosterAgent(
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision, email, ...input } = editInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    if (email) await lockRosterEmail(tx, email);
    const row = await lockRosterAgent(tx, id);
    requireRevision(row.revision, expectedRevision);
    if (email && row.normalizedEmail && row.normalizedEmail !== email)
      throw new HttpError(
        422,
        "ROSTER_EMAIL_LOCKED",
        "An existing roster email cannot be replaced here.",
      );
    if (
      email &&
      !row.normalizedEmail &&
      (await tx.rosterAgent.findUnique({
        where: { normalizedEmail: email },
        select: { id: true },
      }))
    )
      throw new HttpError(
        409,
        "ROSTER_EMAIL_EXISTS",
        "This email already belongs to a roster entry.",
      );
    if (
      row.userId &&
      (input.name !== undefined || input.brokerage !== undefined)
    ) {
      await tx.user.updateMany({
        where: { id: row.userId, role: "agent" },
        data: { name: input.name, brokerage: input.brokerage },
      });
    }
    const saved = await tx.rosterAgent.update({
      where: { id },
      data: {
        ...input,
        ...(email ? { email, normalizedEmail: email } : {}),
        revision: { increment: 1 },
      },
    });
    await audit(tx, actor, "roster.updated", "RosterAgent", id, null, {
      business: saved.business,
      priorBusiness: row.business,
    });
    return saved;
  });
}

const importInput = z
  .object({
    kind: z.enum(["user", "inquiry", "booking", "agreement", "invitation"]),
    id: z.string().min(1).max(200),
  })
  .strict();

export async function importRosterAgent(actor: Principal, raw: unknown) {
  assertCoordinator(actor);
  const { kind, id } = importInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const profile =
      kind === "user"
        ? await tx.user.findFirst({ where: { id, role: "agent" } })
        : null;
    const inquiry =
      kind === "inquiry"
        ? await tx.inquiry.findUnique({ where: { id } })
        : null;
    const booking =
      kind === "booking"
        ? await tx.schedulingBooking.findUnique({ where: { id } })
        : null;
    const agreement =
      kind === "agreement"
        ? await tx.agreement.findUnique({ where: { id } })
        : null;
    const invitation =
      kind === "invitation"
        ? await tx.invitation.findFirst({ where: { id, role: "agent" } })
        : null;
    const linkedId = agreement?.rosterAgentId ?? invitation?.rosterAgentId;
    if (linkedId) return lockRosterAgent(tx, linkedId);
    const source =
      profile ??
      inquiry ??
      booking ??
      (agreement && z.email().safeParse(agreement.userId).success
        ? { name: "", email: agreement.userId }
        : null) ??
      (invitation ? { name: "", email: invitation.email } : null);
    if (!source)
      throw new HttpError(
        404,
        "ROSTER_SOURCE_NOT_FOUND",
        "The earlier agent record could not be found.",
      );
    const data = inquiry?.payload;
    const payload =
      data && typeof data === "object" && !Array.isArray(data) ? data : {};
    const row = await captureRosterLead(tx, {
      name: source.name,
      email: source.email,
      brokerage:
        profile?.brokerage ??
        (typeof payload.brokerage === "string" ? payload.brokerage : undefined),
      phone: typeof payload.phone === "string" ? payload.phone : undefined,
      team: typeof payload.team === "string" ? payload.team : undefined,
      officeAddress:
        typeof payload.officeAddress === "string"
          ? payload.officeAddress
          : undefined,
    });
    if (row.archivedAt)
      throw new HttpError(
        409,
        "INQUIRY_ARCHIVED",
        "This inquiry has been archived.",
      );
    const filter = {
      equals: row.normalizedEmail!,
      mode: "insensitive" as const,
    };
    await tx.inquiry.updateMany({
      where: { rosterAgentId: null, email: filter },
      data: { rosterAgentId: row.id },
    });
    await tx.schedulingBooking.updateMany({
      where: { rosterAgentId: null, email: filter },
      data: { rosterAgentId: row.id },
    });
    await tx.agreement.updateMany({
      where: {
        rosterAgentId: null,
        OR: [{ userId: filter }, ...(profile ? [{ userId: profile.id }] : [])],
      },
      data: { rosterAgentId: row.id },
    });
    await tx.invitation.updateMany({
      where: { role: "agent", rosterAgentId: null, email: filter },
      data: { rosterAgentId: row.id },
    });
    if (profile && !row.userId && row.business !== "hto")
      return tx.rosterAgent.update({
        where: { id: row.id },
        data: { userId: profile.id, revision: { increment: 1 } },
      });
    return row;
  });
}

export async function markAgreementSent(
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision, sentOn } = sentInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const row = await lockRosterAgent(tx, id);
    requireRevision(row.revision, expectedRevision);
    if (row.business === "hto")
      throw new HttpError(
        409,
        "HTO_AGREEMENT_NOT_REQUIRED",
        "Home Team Ohio agents do not need a service agreement.",
      );
    const saved = await tx.rosterAgent.update({
      where: { id },
      data: { agreementSentOn: sentOn, revision: { increment: 1 } },
    });
    await audit(tx, actor, "roster.agreement_sent", "RosterAgent", id, null, {
      sentOn,
    });
    return saved;
  });
}

export async function archiveRosterAgent(
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision, confirmed } = archiveInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const row = await lockRosterAgent(tx, id);
    requireRevision(row.revision, expectedRevision);
    if (!confirmed && !(await canArchiveRosterInquiry(tx, row)))
      throw new HttpError(
        409,
        "ARCHIVE_CONFIRMATION_REQUIRED",
        "Confirm archiving this agent, cancelling unused invitations, and disabling their portal access. Transaction and agreement history will be kept.",
      );
    const user = row.userId
      ? await tx.user.findUnique({
          where: { id: row.userId },
          select: { id: true, role: true },
        })
      : row.normalizedEmail
        ? await tx.user.findFirst({
            where: {
              email: { equals: row.normalizedEmail, mode: "insensitive" },
              role: "agent",
            },
            select: { id: true, role: true },
          })
        : null;
    if (user?.id === actor.id || user?.role === "coordinator")
      throw new HttpError(
        422,
        "COORDINATOR_ARCHIVE_DENIED",
        "The coordinator account cannot be archived as an agent.",
      );
    if (user && user.role !== "agent")
      throw new HttpError(
        409,
        "ROSTER_ACCOUNT_MISMATCH",
        "Review the linked account before archiving this agent.",
      );
    const invitations = await tx.invitation.findMany({
      where: {
        role: "agent",
        acceptedAt: null,
        OR: [
          { rosterAgentId: row.id },
          ...(row.normalizedEmail
            ? [
                {
                  rosterAgentId: null,
                  email: {
                    equals: row.normalizedEmail,
                    mode: "insensitive" as const,
                  },
                },
              ]
            : []),
        ],
      },
      select: { id: true },
    });
    const now = new Date();
    if (invitations.length) {
      const ids = invitations.map(({ id }) => id);
      await tx.invitation.updateMany({
        where: { id: { in: ids } },
        data: { expiresAt: now },
      });
      await tx.outboxJob.updateMany({
        where: {
          topic: "agent.invitation.email",
          idempotencyKey: { in: ids.map((id) => `system-invitation:${id}`) },
          state: { in: ["pending", "running"] },
        },
        data: { state: "cancelled", lockedBy: null, leaseUntil: null },
      });
    }
    if (user) {
      await audit(tx, actor, "identity.access_revoked", "User", user.id, null, {
        reason: "Coordinator archived this roster agent.",
        rosterAgentId: row.id,
      });
      await tx.session.deleteMany({ where: { userId: user.id } });
    }
    await tx.rosterAgent.update({
      where: { id },
      data: { archivedAt: now, revision: { increment: 1 } },
    });
    await audit(tx, actor, "roster.agent_archived", "RosterAgent", id, null, {
      revokedUserId: user?.id ?? null,
      expiredInvitationIds: invitations.map(({ id }) => id),
    });
    return {
      archived: true,
      portalAccessDisabled: !!user,
      cancelledInvitations: invitations.length,
    };
  });
}

/** Restore the original contact and history without creating an account or invitation. */
export async function restoreRosterAgent(
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { expectedRevision } = revisionInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const initial = await tx.rosterAgent.findUnique({
      where: { id },
      select: { normalizedEmail: true },
    });
    if (initial?.normalizedEmail)
      await lockRosterEmail(tx, initial.normalizedEmail);
    await tx.$queryRaw`SELECT id FROM "RosterAgent" WHERE id = ${id} FOR UPDATE`;
    const row = await tx.rosterAgent.findUnique({ where: { id } });
    if (!row)
      throw new HttpError(
        404,
        "ROSTER_AGENT_NOT_FOUND",
        "Agent not found on the roster.",
      );
    requireRevision(row.revision, expectedRevision);
    if (!row.archivedAt)
      throw new HttpError(
        409,
        "ROSTER_ALREADY_ACTIVE",
        "This agent is already on the roster. Refresh to see the current record.",
      );
    const saved = await tx.rosterAgent.update({
      where: { id },
      data: { archivedAt: null, revision: { increment: 1 } },
    });
    await audit(tx, actor, "roster.agent_restored", "RosterAgent", id, null);
    return saved;
  });
}

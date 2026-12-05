import { prisma, type Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  encryptSecret,
  decryptSecret,
  type Principal,
} from "@weatherly/platform";
import { z } from "zod";
import { communicationsConfig, type CommunicationsConfig } from "./gateway";
import type { CommunicationsService } from "./service";
import { businessSignature } from "./business-signature";
import { plainEmailHtml } from "./email-body";
import {
  renderServiceAgreementEmail,
  serviceAgreementFrom,
  serviceAgreementSubject,
} from "./service-agreement-template";

export const serviceAgreementEmailTopic = "service.agreement.email";
const keyFor = (id: string) => `service-agreement:${id}`;
function configured(c: CommunicationsConfig) {
  return !!(
    c.outboundEnabled &&
    c.resendApiKey &&
    c.systemFrom &&
    !c.systemFrom.includes("ireland@ireland.com")
  );
}
function validLink(link: string) {
  try {
    return ["https:", "http:"].includes(new URL(link).protocol);
  } catch {
    return false;
  }
}
export async function captureServiceAgreementRequest(
  tx: Prisma.TransactionClient,
  inquiryId: string,
) {
  const owner = await tx.user.findFirst({
    where: {
      email: { equals: "ireland@weatherlytc.com", mode: "insensitive" },
      role: "coordinator",
    },
    select: { id: true },
  });
  const exists = await tx.serviceAgreementEmail.findUnique({
    where: { inquiryId },
  });
  if (exists) return;
  await tx.serviceAgreementEmail.create({
    data: { inquiryId, ownerId: owner?.id },
  });
  if (owner)
    await queueAgreement(tx, inquiryId, owner.id, communicationsConfig());
}
async function queueAgreement(
  tx: Prisma.TransactionClient,
  inquiryId: string,
  ownerId: string,
  config: CommunicationsConfig,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`merge-settings:${ownerId}`}))::text`;
  await tx.$queryRaw`SELECT "inquiryId" FROM "ServiceAgreementEmail" WHERE "inquiryId" = ${inquiryId} FOR UPDATE`;
  const request = await tx.serviceAgreementEmail.findUniqueOrThrow({
    where: { inquiryId },
    include: { inquiry: { include: { rosterAgent: true } } },
  });
  if (
    request.state !== "waiting" ||
    (request.ownerId && request.ownerId !== ownerId)
  )
    return false;
  if (
    request.inquiry.rosterAgent?.business === "hto" ||
    request.inquiry.rosterAgent?.archivedAt ||
    ["closed", "approved", "agreement_sent"].includes(request.inquiry.status)
  ) {
    await tx.serviceAgreementEmail.update({
      where: { inquiryId },
      data: {
        state:
          request.inquiry.rosterAgent?.business === "hto"
            ? "not_required"
            : "cancelled",
      },
    });
    return false;
  }
  const settings = await tx.mergeFieldSettings.findUnique({
    where: { ownerId },
  });
  if (!validLink(settings?.serviceAgreementLink || "") || !configured(config))
    return false;
  await tx.serviceAgreementEmail.update({
    where: { inquiryId },
    data: { ownerId, state: "queued", queuedAt: new Date() },
  });
  await tx.outboxJob.upsert({
    where: { idempotencyKey: keyFor(inquiryId) },
    create: {
      topic: serviceAgreementEmailTopic,
      idempotencyKey: keyFor(inquiryId),
      payload: { inquiryId },
    },
    update: {
      state: "pending",
      attempts: 0,
      leaseUntil: null,
      lockedBy: null,
      error: null,
      availableAt: new Date(),
      payload: { inquiryId },
    },
  });
  return true;
}
export async function agreementRequests(
  actor: Principal,
  rosterAgentId?: string,
) {
  assertCoordinator(actor);
  const [settings, requests] = await Promise.all([
    prisma.mergeFieldSettings.findUnique({ where: { ownerId: actor.id } }),
    prisma.serviceAgreementEmail.findMany({
      where: {
        OR: [{ ownerId: actor.id }, { ownerId: null }],
        ...(rosterAgentId ? { inquiry: { rosterAgentId } } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: {
        inquiryId: true,
        state: true,
        createdAt: true,
        acceptedAt: true,
        errorCode: true,
        inquiry: {
          select: {
            name: true,
            email: true,
            status: true,
            rosterAgent: { select: { business: true, archivedAt: true } },
          },
        },
      },
    }),
  ]);
  const linkConfigured = validLink(settings?.serviceAgreementLink || ""),
    deliveryConfigured = configured(communicationsConfig());
  return {
    linkConfigured,
    deliveryConfigured,
    settingsRevision: settings?.revision ?? null,
    requests: requests.map(({ inquiry, ...r }) => ({
      ...r,
      name: inquiry.name,
      email: inquiry.email,
      state:
        inquiry.rosterAgent?.business === "hto"
          ? "not_required"
          : inquiry.rosterAgent?.archivedAt ||
              ["closed", "approved", "agreement_sent"].includes(inquiry.status)
            ? "cancelled"
            : r.state === "waiting"
              ? !linkConfigured
                ? "waiting_link"
                : !deliveryConfigured
                  ? "waiting_delivery"
                  : "ready"
              : r.state,
    })),
  };
}
export async function queueWaitingAgreements(actor: Principal, raw: unknown) {
  assertCoordinator(actor);
  const input = z
    .object({
      expectedSettingsRevision: z.number().int().nullable(),
      requestIds: z.array(z.string().min(1)).max(200).optional(),
    })
    .strict()
    .parse(raw);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`merge-settings:${actor.id}`}))::text`;
    const settings = await tx.mergeFieldSettings.findUnique({
      where: { ownerId: actor.id },
    });
    if ((settings?.revision ?? null) !== input.expectedSettingsRevision)
      throw new HttpError(
        409,
        "REVISION_CONFLICT",
        "Settings changed; refresh first.",
      );
    if (!validLink(settings?.serviceAgreementLink || ""))
      throw new HttpError(
        409,
        "AGREEMENT_LINK_REQUIRED",
        "Agreement emails are waiting on the service agreement link.",
      );
    if (!configured(communicationsConfig()))
      throw new HttpError(
        503,
        "SYSTEM_EMAIL_NOT_CONFIGURED",
        "Email delivery is unavailable.",
      );
    const rows = await tx.serviceAgreementEmail.findMany({
      where: {
        state: "waiting",
        OR: [{ ownerId: actor.id }, { ownerId: null }],
        ...(input.requestIds ? { inquiryId: { in: input.requestIds } } : {}),
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    });
    let queued = 0;
    for (const row of rows)
      if (
        await queueAgreement(
          tx,
          row.inquiryId,
          actor.id,
          communicationsConfig(),
        )
      )
        queued++;
    return { queued };
  });
}
export async function sendQueuedServiceAgreement(
  service: CommunicationsService,
  payload: unknown,
) {
  const { inquiryId } = z
    .object({ inquiryId: z.string().min(1) })
    .parse(payload);
  const request = await prisma.serviceAgreementEmail.findUnique({
    where: { inquiryId },
    include: { inquiry: { include: { rosterAgent: true } } },
  });
  if (!request || !["queued", "failed"].includes(request.state))
    return { alreadyHandled: true };
  const block = async (state: string, errorCode?: string) => {
    await prisma.serviceAgreementEmail.update({
      where: { inquiryId },
      data: { state, errorCode },
    });
    return { blocked: true };
  };
  if (request.inquiry.rosterAgent?.business === "hto")
    return block("not_required");
  if (
    request.inquiry.rosterAgent?.archivedAt ||
    ["closed", "approved", "agreement_sent"].includes(request.inquiry.status)
  )
    return block("cancelled");
  const owner = request.ownerId
    ? await prisma.user.findUnique({
        where: { id: request.ownerId },
        select: { role: true },
      })
    : null;
  if (owner?.role !== "coordinator")
    return block("waiting", "OWNER_UNAVAILABLE");
  const settings = await prisma.mergeFieldSettings.findUnique({
    where: { ownerId: request.ownerId! },
  });
  const link = settings?.serviceAgreementLink || "";
  if (!validLink(link))
    return block(
      request.attemptedAt ? "needs_review" : "waiting",
      "AGREEMENT_LINK_REQUIRED",
    );
  if (!configured(service.config))
    throw new HttpError(
      503,
      "SYSTEM_EMAIL_NOT_CONFIGURED",
      "Agreement email delivery unavailable.",
    );
  let message: {
    from: string;
    reply_to: string;
    to: string[];
    subject: string;
    html: string;
    text: string;
    link: string;
  };
  if (request.encryptedSnapshot) {
    if (
      !request.attemptedAt ||
      Date.now() - request.attemptedAt.getTime() > 23 * 60 * 60 * 1000
    )
      return block("needs_review", "DELIVERY_WINDOW_EXPIRED");
    message = JSON.parse(decryptSecret(request.encryptedSnapshot));
    if (message.link !== link)
      return block("needs_review", "AGREEMENT_LINK_CHANGED");
  } else {
    const sig = businessSignature(settings, "weatherly");
    message = {
      from: serviceAgreementFrom,
      reply_to: "ireland@weatherlytc.com",
      to: [request.inquiry.email],
      subject: serviceAgreementSubject,
      ...renderServiceAgreementEmail({
        name: request.inquiry.name,
        link,
        signatureHtml:
          sig.format === "html" ? sig.value : plainEmailHtml(sig.value),
      }),
      link,
    };
    await prisma.serviceAgreementEmail.update({
      where: { inquiryId },
      data: {
        attemptedAt: new Date(),
        encryptedSnapshot: encryptSecret(JSON.stringify(message)),
      },
    });
  }
  const { link: _link, ...body } = message;
  const response = await service.fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${service.config.resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": keyFor(inquiryId),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    await prisma.serviceAgreementEmail.update({
      where: { inquiryId },
      data: { state: "failed", errorCode: "SYSTEM_EMAIL_FAILED" },
    });
    throw new HttpError(
      502,
      "SYSTEM_EMAIL_FAILED",
      "Agreement email delivery failed.",
    );
  }
  const result = z
    .object({ id: z.string().min(1) })
    .parse(await response.json());
  await prisma.serviceAgreementEmail.update({
    where: { inquiryId },
    data: {
      state: "accepted",
      acceptedAt: new Date(),
      providerMessageId: result.id,
      encryptedSnapshot: null,
      errorCode: null,
    },
  });
  return { providerMessageId: result.id };
}

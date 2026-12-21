import { weatherlyEmail } from "@weatherly/platform/handoff-contracts";
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { z } from "zod";
import { prisma, type Prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
  asyncHandler,
  principal,
} from "@weatherly/platform";
import type { Router } from "express";
import type { CommunicationsService } from "./service";
import { assertConfigured } from "./gateway";
import { businessSignature } from "./business-signature";
import { editorEmailHtml } from "./email-body";
import {
  signatureBlock,
  expandSignatureBlocks,
  sanitizeSignatureHtml,
} from "./signature-html";
import {
  sanitizeEmailHtml,
  emailHtmlText,
  emailMimeContent,
} from "./email-html";
import { fillGeneralFields } from "./general-fields";
import { jobActor } from "./gmail-job-actor";

export const generalSendTopic = "gmail.general-send";
const recipients = z.array(z.email().transform((v) => v.toLowerCase())).max(80);
const inputSchema = z
  .object({
    sendFromBusiness: z.literal("weatherly").default("weatherly"),
    to: recipients,
    cc: recipients.default([]),
    subject: z
      .string()
      .max(998)
      .refine((v) => !/[\r\n]/.test(v)),
    body: z.string().max(1000000),
    templateId: z.string().nullable().optional(),
    todoId: z.string().nullable().optional(),
  })
  .strict();
export const generalSenders = {
  hto: "office@hometeamohio.com",
  weatherly: weatherlyEmail,
} as const;
export async function previewGeneral(
  actor: Principal,
  raw: unknown,
  now = new Date(),
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  assertCoordinator(actor);
  const data = inputSchema.parse(raw);
  if (
    data.templateId &&
    !(await db.communicationTemplate.findFirst({
      where: { id: data.templateId, active: true, side: "general" },
      select: { id: true },
    }))
  )
    throw new HttpError(
      422,
      "GENERAL_TEMPLATE_REQUIRED",
      "Choose an active General template.",
    );
  if (
    data.todoId &&
    !(await db.privateTodo.findFirst({
      where: {
        id: data.todoId,
        ownerId: actor.id,
        recurringId: { not: null },
      },
      select: { id: true },
    }))
  )
    throw new HttpError(
      404,
      "TODO_NOT_FOUND",
      "This recurring to-do is unavailable.",
    );
  const settings = await db.mergeFieldSettings.findUnique({
      where: { ownerId: actor.id },
    }),
    sig = businessSignature(settings, data.sendFromBusiness);
  const subject = fillGeneralFields(data.subject, now),
    body = sanitizeEmailHtml(fillGeneralFields(data.body, now));
  const signature = sig.value.trim()
    ? sanitizeSignatureHtml(editorEmailHtml(sig.value, sig.format))
    : "";
  const previewHtml = body + (signature ? signatureBlock(signature) : "");
  const previewFingerprint = createHash("sha256")
    .update(JSON.stringify({ ...data, subject, body, previewHtml }))
    .digest("hex");
  return {
    ...data,
    subject,
    body,
    previewHtml,
    previewFingerprint,
    fromEmail: generalSenders[data.sendFromBusiness],
  };
}
export async function createGeneral(actor: Principal, raw: unknown) {
  assertCoordinator(actor);
  const { previewFingerprint, ...data } = inputSchema
    .extend({ previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/) })
    .parse(raw);
  return prisma.$transaction(async (tx) => {
    const p = await previewGeneral(actor, data, new Date(), tx);
    if (p.previewFingerprint !== previewFingerprint)
      throw new HttpError(
        409,
        "GENERAL_PREVIEW_CHANGED",
        "The email or signature changed. Review the current preview before sending.",
      );
    return tx.generalEmail.create({
      data: {
        ownerId: actor.id,
        sendFromBusiness: p.sendFromBusiness,
        to: p.to,
        cc: p.cc,
        subject: p.subject,
        body: p.body,
        previewHtml: p.previewHtml,
        previewFingerprint: p.previewFingerprint,
        source: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue,
        templateId: p.templateId,
        todoId: p.todoId,
      },
    });
  });
}
export async function approvedSender(
  service: CommunicationsService,
  ownerId: string,
  business: string,
) {
  const address = generalSenders[business as keyof typeof generalSenders];
  if (!address)
    throw new HttpError(422, "INVALID_SENDER", "Choose a configured sender.");
  const connection = await prisma.integrationConnection.findFirst({
    where: { provider: "gmail", ownerId, status: "connected" },
    select: { displayEmail: true, scopes: true },
  });
  if (
    (connection?.displayEmail || service.config.mailbox)?.toLowerCase() ===
    address
  )
    return address;
  const scopes = Array.isArray(connection?.scopes) ? connection.scopes : [];
  if (
    !scopes.includes("https://www.googleapis.com/auth/gmail.settings.basic") &&
    !scopes.includes("https://mail.google.com/")
  )
    throw new HttpError(
      503,
      "SENDER_NOT_VERIFIED",
      "Authorize sender verification before using an alternate verified Gmail address.",
    );
  let aliases: {
    sendAs?: { sendAsEmail: string; verificationStatus?: string }[];
  };
  try {
    aliases = await service.request(ownerId, "/settings/sendAs");
  } catch {
    throw new HttpError(
      503,
      "SENDER_NOT_VERIFIED",
      "The selected address must be a verified Gmail send-as address on the connected mailbox before sending.",
    );
  }
  if (
    !aliases.sendAs?.some(
      (a) =>
        a.sendAsEmail.toLowerCase() === address &&
        a.verificationStatus === "accepted",
    )
  )
    throw new HttpError(
      503,
      "SENDER_NOT_VERIFIED",
      "Verify this sender on the connected mailbox before sending.",
    );
  return address;
}
export async function queueGeneral(
  service: CommunicationsService,
  actor: Principal,
  id: string,
  raw: unknown,
) {
  assertCoordinator(actor);
  const { revision } = z
    .object({
      revision: z.number().int().positive(),
      confirmed: z.literal(true),
    })
    .strict()
    .parse(raw);
  const row = await prisma.generalEmail.findFirst({
    where: { id, ownerId: actor.id },
  });
  if (!row)
    throw new HttpError(404, "GENERAL_DRAFT_NOT_FOUND", "Email not found.");
  if (row.status !== "draft") {
    if (["queued", "sending", "sent", "delivery_unknown"].includes(row.status))
      return row;
    throw new HttpError(
      409,
      "GENERAL_DRAFT_CHANGED",
      "Email changed. Reopen and review it.",
    );
  }
  if (row.revision !== revision)
    throw new HttpError(
      409,
      "GENERAL_DRAFT_CHANGED",
      "Email changed. Reopen and review it.",
    );
  if (
    !row.subject.trim() ||
    !emailHtmlText(row.body).trim() ||
    !(row.to as string[]).length
  )
    throw new HttpError(
      422,
      "INCOMPLETE_EMAIL",
      "Add To, Subject and Message before sending.",
    );
  if (row.templateId) {
    const t = await prisma.communicationTemplate.findFirst({
      where: { id: row.templateId, side: "general", active: true },
    });
    if (!t || t.isPlaceholder)
      throw new HttpError(
        422,
        "TEMPLATE_PLACEHOLDER",
        "Choose a current, completed General template before sending.",
      );
  }
  const refreshed = await previewGeneral(actor, row.source);
  if (refreshed.previewFingerprint !== row.previewFingerprint)
    throw new HttpError(
      409,
      "GENERAL_PREVIEW_CHANGED",
      "The email fields or signature changed. Refresh the preview before sending.",
    );
  assertConfigured(service.config, true);
  if (row.sendFromBusiness !== "weatherly")
    throw new HttpError(409, "SENDER_RETIRED", "Create a new draft to use the Weatherly sender.");
  await approvedSender(service, actor.id, "weatherly");
  if (
    !(await prisma.integrationConnection.findFirst({
      where: { provider: "gmail", ownerId: actor.id, status: "connected" },
      select: { id: true },
    }))
  )
    throw new HttpError(
      503,
      "GMAIL_NOT_CONNECTED",
      "Connect the approved mailbox first.",
    );
  return prisma.$transaction(async (tx) => {
    const saved = await tx.generalEmail.updateMany({
      where: { id, ownerId: actor.id, revision, status: "draft" },
      data: {
        status: "queued",
        approvedAt: new Date(),
        revision: { increment: 1 },
      },
    });
    if (!saved.count)
      throw new HttpError(
        409,
        "GENERAL_DRAFT_CHANGED",
        "Email changed. Refresh before sending.",
      );
    await tx.outboxJob.create({
      data: {
        topic: generalSendTopic,
        payload: { id, ownerId: actor.id },
        idempotencyKey: `general-email:${id}`,
      },
    });
    return tx.generalEmail.findUniqueOrThrow({ where: { id } });
  });
}
/** Durable claim plus stable Message-ID: uncertain dispatch is reconciled, never blindly retried. */
export async function sendGeneralJob(
  service: CommunicationsService,
  raw: unknown,
) {
  const { id, ownerId } = z
    .object({ id: z.string(), ownerId: z.string() })
    .strict()
    .parse(raw);
  await jobActor(ownerId);
  const row = await prisma.generalEmail.findFirst({ where: { id, ownerId } });
  if (!row || row.status === "sent" || !row.approvedAt)
    return { ignored: true };
  const reconciling = ["sending", "delivery_unknown"].includes(row.status);
  if (!reconciling && row.sendFromBusiness !== "weatherly")
    return { ignored: true, reason: "Retired sender" };
  assertConfigured(service.config, !reconciling);
  const from = reconciling
      ? generalSenders[row.sendFromBusiness as keyof typeof generalSenders]
      : await approvedSender(service, ownerId, row.sendFromBusiness),
    messageId = `<weatherly-general-${createHash("sha256").update(id).digest("hex")}@${from.split("@")[1]}>`;
  let sent: { id: string; threadId: string } | undefined;
  if (["sending", "delivery_unknown"].includes(row.status)) {
    const found = await service.request<{
      messages?: { id: string; threadId: string }[];
    }>(
      ownerId,
      `/messages?q=${encodeURIComponent("rfc822msgid:" + messageId)}`,
    );
    if (found.messages?.length === 1) sent = found.messages[0];
    else {
      return { deliveryUnknown: true };
    }
  } else {
    if (row.status !== "queued") return { ignored: true };
    const compiled = await nodemailer
      .createTransport({
        streamTransport: true,
        buffer: true,
        newline: "windows",
      })
      .sendMail({
        from,
        to: row.to as string[],
        cc: row.cc as string[],
        subject: row.subject,
        ...emailMimeContent(row.previewHtml, "html", row.subject),
        messageId,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
    if (!Buffer.isBuffer(compiled.message))
      throw new Error("Expected buffered MIME output.");
    if (
      !(
        await prisma.generalEmail.updateMany({
          where: { id, ownerId, status: "queued" },
          data: { status: "sending" },
        })
      ).count
    )
      return { alreadyClaimed: true };
    try {
      await jobActor(ownerId);
      sent = await service.request(ownerId, "/messages/send", "POST", {
        raw: compiled.message.toString("base64url"),
      });
    } catch (e) {
      await prisma.generalEmail.updateMany({
        where: { id, status: "sending" },
        data: { status: "delivery_unknown" },
      });
      throw e;
    }
  }
  if (!sent?.id || !sent.threadId) {
    await prisma.generalEmail.updateMany({
      where: { id, status: "sending" },
      data: { status: "delivery_unknown" },
    });
    throw new HttpError(
      502,
      "GENERAL_DELIVERY_UNKNOWN",
      "The mailbox did not confirm delivery. Review it before attempting another email.",
    );
  }
  return prisma.$transaction(async (tx) => {
    const thread = await tx.emailThread.upsert({
      where: {
        ownerId_providerThreadId_lifecycleKey: {
          ownerId,
          providerThreadId: sent!.threadId,
          lifecycleKey: "general",
        },
      },
      create: {
        ownerId,
        providerThreadId: sent!.threadId,
        lifecycleKey: "general",
        subject: row.subject,
        status: "general",
        details: { general: true },
      },
      update: {},
    });
    await tx.emailMessage.upsert({
      where: { providerMessageId: sent!.id },
      create: {
        providerMessageId: sent!.id,
        threadId: thread.id,
        fromEmail: from,
        to: row.to as Prisma.InputJsonValue,
        cc: row.cc as Prisma.InputJsonValue,
        subject: row.subject,
        text: emailHtmlText(expandSignatureBlocks(row.previewHtml)),
        html: expandSignatureBlocks(row.previewHtml),
        sentAt: new Date(),
        direction: "outbound",
        details: { general: true, internetMessageId: messageId },
      },
      update: {},
    });
    await tx.generalEmail.update({
      where: { id },
      data: {
        status: "sent",
        sentAt: new Date(),
        providerMessageId: sent!.id,
        revision: { increment: 1 },
      },
    });
    if (row.todoId)
      await tx.privateTodo.updateMany({
        where: { id: row.todoId, ownerId, completedAt: null },
        data: { completedAt: new Date(), revision: { increment: 1 } },
      });
    return { sent: true };
  });
}
export function registerGeneralRoutes(
  router: Router,
  service: CommunicationsService,
) {
  router.use("/general", (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.post(
    "/general/authorize-senders",
    asyncHandler(async (req, res) =>
      res.json(await service.connect(principal(req), true)),
    ),
  );
  router.post(
    "/general/preview",
    asyncHandler(async (req, res) =>
      res.json(await previewGeneral(principal(req), req.body)),
    ),
  );
  router.post(
    "/general/drafts",
    asyncHandler(async (req, res) =>
      res.status(201).json(await createGeneral(principal(req), req.body)),
    ),
  );
  router.get(
    "/general/emails",
    asyncHandler(async (req, res) => {
      const a = principal(req);
      assertCoordinator(a);
      res.json(
        await prisma.generalEmail.findMany({
          where: { ownerId: a.id },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            subject: true,
            status: true,
            sentAt: true,
            createdAt: true,
          },
          take: 100,
        }),
      );
    }),
  );
  router.post(
    "/general/drafts/:id/reconcile",
    asyncHandler(async (req, res) => {
      const actor = principal(req);
      assertCoordinator(actor);
      const row = await prisma.generalEmail.findFirst({
        where: {
          id: String(req.params.id),
          ownerId: actor.id,
          status: { in: ["sending", "delivery_unknown"] },
        },
      });
      if (!row)
        throw new HttpError(
          409,
          "GENERAL_RECONCILE_UNAVAILABLE",
          "Only an uncertain delivery can be checked here.",
        );
      res.json(
        await sendGeneralJob(service, { id: row.id, ownerId: actor.id }),
      );
    }),
  );
  router.post(
    "/general/drafts/:id/send",
    asyncHandler(async (req, res) =>
      res.json(
        await queueGeneral(
          service,
          principal(req),
          String(req.params.id),
          req.body,
        ),
      ),
    ),
  );
}

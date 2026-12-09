import { materializeRecurringTodos } from "../../../packages/matters/src/private-notes/recurring";
import "dotenv/config";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { prisma } from "@weatherly/db";
import {
  createCommunicationsService,
  createCommunicationJobHandlers,
  refreshTemplateDrafts,
  createPrivateReminderService,
} from "@weatherly/communications";
import { registerMatterChangeHook } from "@weatherly/matters";
import { syncDotloop } from "@weatherly/dotloop";
import { processReview, prepareIntakeReview } from "@weatherly/ai";
import {
  recordIntakeGift,
  queueTerminatedServiceCheckouts,
  expireTerminatedServiceCheckout,
} from "@weatherly/billing";
import { createObjectStore } from "@weatherly/documents";
import { createHandoffJobHandlers } from "./handoff-jobs";
import {
  claimJob,
  executeJob,
  workerIdentity,
  type JobRegistry,
} from "../../../packages/platform/src/jobs";
const id = workerIdentity();
registerMatterChangeHook(async (tx, actor, matterId) => {
  await refreshTemplateDrafts(tx, actor, matterId);
  await queueTerminatedServiceCheckouts(tx, actor, matterId);
});
let stopping = false;
let lastPoll = Date.now();
let lastHeartbeat = 0;
let lastCleanup = 0;
let lastReminderCheck = 0;
const privateReminders = createPrivateReminderService();
const communicationsHandlers = createCommunicationJobHandlers(
  createCommunicationsService(),
);
const handlers: JobRegistry = {
  ...communicationsHandlers,
  ...createHandoffJobHandlers(
    createObjectStore(),
    communicationsHandlers["system.email"],
  ),
  "billing.expire_checkout": (payload) =>
    expireTerminatedServiceCheckout(payload),
  "reminder.digest": (payload) => privateReminders.handleDigest(payload),
  "dotloop.sync": async (payload) => {
    const { linkId } = z.object({ linkId: z.string() }).parse(payload);
    await syncDotloop(linkId);
  },
  "ai.extract": async (payload) => {
    const input = z.object({ proposalId: z.string() }).parse(payload);
    await processReview(input.proposalId);
  },
  "intake.submitted": async (payload) => {
    const input = z
      .object({ matterId: z.string(), submissionId: z.string() })
      .parse(payload);
    await recordIntakeGift(input.matterId, input.submissionId);
    await prepareIntakeReview(input.matterId, input.submissionId);
  },
};
const health = createServer(async (req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  try {
    await prisma.$queryRaw`SELECT 1`;
    const ok = !stopping && Date.now() - lastPoll < 180000;
    res
      .writeHead(ok ? 200 : 503, { "Content-Type": "application/json" })
      .end(JSON.stringify({ status: ok ? "ok" : "stale" }));
  } catch {
    res.writeHead(503).end('{"status":"unavailable"}');
  }
});
health.listen(
  Number(process.env.WORKER_PORT || 5000),
  process.env.NODE_ENV === "production" ? "::" : "127.0.0.1",
);
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});
console.log("Weatherly worker started");
let lastRecurringCheck = 0;
while (!stopping) {
  try {
    const job = await claimJob(id);
    lastPoll = Date.now();
    if (lastPoll - lastHeartbeat > 30000) {
      await prisma.workerHeartbeat.upsert({
        where: { id },
        create: { id, lastSeenAt: new Date() },
        update: { lastSeenAt: new Date() },
      });
      lastHeartbeat = lastPoll;
    }
    if (lastPoll - lastCleanup > 3600000) {
      const old = new Date(lastPoll - 86400000);
      await prisma.requestLimit.deleteMany({ where: { resetAt: { lt: old } } });
      await prisma.workerHeartbeat.deleteMany({
        where: { lastSeenAt: { lt: old } },
      });
      lastCleanup = lastPoll;
    }
    if (lastPoll - lastReminderCheck >= 60000) {
      await privateReminders.enqueueScheduled();
      lastReminderCheck = lastPoll;
    }
    if (lastPoll - lastRecurringCheck >= 60000) {
      await materializeRecurringTodos();
      lastRecurringCheck = lastPoll;
    }
    if (job) await executeJob(id, job, handlers);
    else await delay(1000);
  } catch {
    console.warn("Worker database temporarily unavailable");
    await delay(5000);
  }
}
health.close();
await prisma.$disconnect();

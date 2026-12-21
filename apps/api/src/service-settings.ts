import { Router } from "express";
import { z } from "zod";
import { prisma } from "@weatherly/db";
import { weatherlyEmail } from "@weatherly/platform/handoff-contracts";
import { serviceSettings } from "@weatherly/platform/service-settings";
import {
  assertCoordinator,
  asyncHandler,
  principal,
  HttpError,
} from "@weatherly/platform";
import { audit } from "@weatherly/matters";
async function visibleServiceSettings(db?: Parameters<typeof serviceSettings>[0]) {
  const { id, offerClosingGifts, revision } = await serviceSettings(db);
  return { id, offerClosingGifts, revision, weatherlyBusinessEmail: weatherlyEmail };
}

export function createServiceSettingsRouter() {
  const r = Router();
  r.get(
    "/",
    asyncHandler(async (req, res) => {
      assertCoordinator(principal(req));
      res.set("Cache-Control", "private, no-store");
      res.json(await visibleServiceSettings());
    }),
  );
  r.patch(
    "/",
    asyncHandler(async (req, res) => {
      const actor = principal(req);
      assertCoordinator(actor);
      const { revision, offerClosingGifts } = z
        .object({
          revision: z.number().int().positive(),
          offerClosingGifts: z.boolean(),
          weatherlyBusinessEmail: z.literal(weatherlyEmail).optional(),
        })
        .strict()
        .parse(req.body);
      res.json(
        await prisma.$transaction(async (tx) => {
          const changed = await tx.serviceSettings.updateMany({
            where: { id: "default", revision },
            data: { offerClosingGifts, revision: { increment: 1 } },
          });
          if (!changed.count)
            throw new HttpError(
              409,
              "REVISION_CONFLICT",
              "Settings changed. Refresh and try again.",
            );
          await audit(
            tx,
            actor,
            "service_settings.updated",
            "ServiceSettings",
            "default",
            null,
            { offerClosingGifts },
          );
          return visibleServiceSettings(tx);
        }),
      );
    }),
  );
  return r;
}

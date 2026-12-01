import { Router } from "express";
import { z } from "zod";
import { prisma } from "@weatherly/db";
import { serviceSettings } from "@weatherly/platform/service-settings";
import {
  assertCoordinator,
  asyncHandler,
  principal,
  HttpError,
} from "@weatherly/platform";
import { audit } from "@weatherly/matters";
export function createServiceSettingsRouter() {
  const r = Router();
  r.get(
    "/",
    asyncHandler(async (req, res) => {
      assertCoordinator(principal(req));
      res.set("Cache-Control", "private, no-store");
      res.json(await serviceSettings());
    }),
  );
  r.patch(
    "/",
    asyncHandler(async (req, res) => {
      const actor = principal(req);
      assertCoordinator(actor);
      const { revision, ...values } = z
        .object({
          revision: z.number().int().positive(),
          offerClosingGifts: z.boolean(),
          weatherlyBusinessEmail: z.email().max(254),
          htoBusinessEmail: z.email().max(254),
        })
        .strict()
        .parse(req.body);
      res.json(
        await prisma.$transaction(async (tx) => {
          const changed = await tx.serviceSettings.updateMany({
            where: { id: "default", revision },
            data: { ...values, revision: { increment: 1 } },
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
            values,
          );
          return serviceSettings(tx);
        }),
      );
    }),
  );
  return r;
}

import type { Router } from "express";
import { asyncHandler, principal } from "@weatherly/platform";
import { getCompliance, updateCompliance } from "./service";
export function registerComplianceRoutes(router: Router) {
  router.get(
    "/:id/compliance",
    asyncHandler(async (req, res) =>
      res
        .set("Cache-Control", "private, no-store")
        .json(await getCompliance(principal(req), String(req.params.id))),
    ),
  );
  router.patch(
    "/:id/compliance",
    asyncHandler(async (req, res) =>
      res
        .set("Cache-Control", "private, no-store")
        .json(
          await updateCompliance(
            principal(req),
            String(req.params.id),
            req.body,
          ),
        ),
    ),
  );
}

import { listTransactionView } from "./transaction-views";
import {
  addManualClosing,
  updateManualClosing,
} from "../hto-operations/manual";
import { updateFileFacts } from "../commands/file-facts";
import { linkedClosingEdit, htoPrice } from "../hto-operations/contracts";
import { requireMatter } from "../access";
import { HttpError } from "@weatherly/platform";
import { Router } from "express";
import {
  assertCoordinator,
  asyncHandler,
  principal,
  type Principal,
} from "@weatherly/platform";
import { prisma } from "@weatherly/db";
import { listNewIntakes } from "./intakes";
import { listPortfolioCalendar, listPortfolioDue } from "./calendar";
import { listAgentCalendar } from "./agent-calendar";
import {
  listPortfolioTransactions,
  pagination,
  type PortfolioDependencies,
} from "./transactions";

export { listPortfolioCalendar, listPortfolioDue } from "./calendar";
export {
  listPortfolioTransactions,
  type PortfolioDependencies,
} from "./transactions";

async function listEmailAttention(actor: Principal) {
  assertCoordinator(actor);
  return prisma.$queryRaw<
    {
      id: string;
      matterId: string;
      propertyAddress: string;
      subject: string;
      status: string;
      total: bigint;
    }[]
  >`
    SELECT d.id, d."matterId", m."propertyAddress", d.subject, d.status,
           count(*) OVER () AS total
    FROM "EmailDraft" d JOIN "Matter" m ON m.id = d."matterId"
    WHERE d."createdById" = ${actor.id}
      AND m.stage IN ('under_contract', 'closing', 'listing')
      AND (d.status IN ('failed', 'delivery_unknown') OR (
        d.status IN ('queued', 'sending') AND EXISTS (
          SELECT 1 FROM "OutboxJob" j WHERE j."idempotencyKey" = d."sendKey"
            AND j.topic = 'gmail.send' AND j.state = 'failed'
        )
      ))
    ORDER BY d."updatedAt" DESC, d.id DESC
    LIMIT 1
  `.then(([latest]) =>
    latest ? { ...latest, total: Number(latest.total) } : null,
  );
}

export function createPortfolioRouter(dependencies: PortfolioDependencies) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  router.get(
    "/transactions",
    asyncHandler(async (req, res) => {
      res.json(
        await listPortfolioTransactions(
          principal(req),
          req.query,
          dependencies,
        ),
      );
    }),
  );
  router.get(
    "/your-transactions",
    asyncHandler(async (req, res) =>
      res.json(await listTransactionView(principal(req), req.query, false)),
    ),
  );
  router.get(
    "/weatherly-operations",
    asyncHandler(async (req, res) =>
      res.json(await listTransactionView(principal(req), req.query, true)),
    ),
  );
  router.post(
    "/weatherly-operations/rows",
    asyncHandler(async (req, res) =>
      res
        .status(201)
        .json(await addManualClosing(principal(req), req.body, true)),
    ),
  );
  router.patch(
    "/weatherly-operations/rows/:id",
    asyncHandler(async (req, res) =>
      res.json(
        await updateManualClosing(
          principal(req),
          String(req.params.id),
          req.body,
          true,
        ),
      ),
    ),
  );
  router.patch(
    "/weatherly-operations/files/:id",
    asyncHandler(async (req, res) => {
      const actor = principal(req);
      assertCoordinator(actor);
      const id = String(req.params.id);
      const { finalSalePriceCents, ...facts } = linkedClosingEdit
        .omit({ listPriceCents: true })
        .extend({
          finalSalePriceCents: htoPrice.nullable().optional(),
        })
        .parse(req.body);
      res.json(
        await prisma.$transaction(async (tx) => {
          const file = await requireMatter(actor, id, true, tx);
          if (
            file.business === "hto" ||
            !["under_contract", "closing", "closed", "terminated"].includes(
              file.stage,
            )
          )
            throw new HttpError(
              409,
              "FILE_FACTS_UNAVAILABLE",
              "Select a Weatherly transaction.",
            );
          if (
            (finalSalePriceCents !== undefined && file.stage !== "closed") ||
            (facts.purchasePriceCents !== undefined && file.stage === "closed")
          )
            throw new HttpError(
              422,
              "INVALID_PRICE",
              "Use Final sale price to edit a closed file.",
            );
          if (
            facts.agentRosterId &&
            facts.agentRosterId !== file.agentRosterId &&
            !(await tx.rosterAgent.findFirst({
              where: {
                id: facts.agentRosterId,
                business: "weatherly",
                archivedAt: null,
              },
              select: { id: true },
            }))
          )
            throw new HttpError(
              422,
              "WEATHERLY_AGENT_REQUIRED",
              "Select an active Weatherly agent.",
            );
          return updateFileFacts(
            tx,
            actor,
            id,
            { ...facts, finalSalePriceCents },
            { editWeatherlyHistory: true },
          );
        }),
      );
    }),
  );
  router.get(
    "/agent-calendar",
    asyncHandler(async (req, res) => {
      res.json(await listAgentCalendar(principal(req), req.query));
    }),
  );
  router.get(
    "/calendar",
    asyncHandler(async (req, res) => {
      res.json(await listPortfolioCalendar(principal(req), req.query));
    }),
  );
  router.get(
    "/due",
    asyncHandler(async (req, res) => {
      res.json(await listPortfolioDue(principal(req), dependencies));
    }),
  );
  router.get(
    "/intakes",
    asyncHandler(async (req, res) => {
      const actor = principal(req);
      assertCoordinator(actor);
      const { page, limit } = pagination.strict().parse(req.query);
      res.json(await listNewIntakes(actor, page, limit));
    }),
  );
  router.get(
    "/email-attention",
    asyncHandler(async (req, res) => {
      res.json(await listEmailAttention(principal(req)));
    }),
  );
  return router;
}

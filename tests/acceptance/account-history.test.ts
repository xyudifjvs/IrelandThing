import * as closingModel from "../../apps/web/app/(workspace)/workspace/_features/hto-operations/model";
import { canonicalPortalTimeline } from "../../packages/matters/src/projections/canonical-timeline";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { ZodError } from "zod";
import { prisma, type Prisma } from "@weatherly/db";
import {
  hashToken,
  HttpError,
  sanitizeError,
  type Principal,
} from "@weatherly/platform";
import { sessionMiddleware } from "../../packages/identity/src/index";
import { createBillingRouter } from "../../packages/billing/src/http";
import {
  listAccountPayments,
  listAccountTransactions,
  resumeAccountPayment,
} from "../../packages/billing/src/account";
import { createMcpRouter } from "../../packages/assistant/src/mcp";
import * as React from "react";
import { createElement, type ComponentType } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import Link from "next/link";
import Image from "next/image";
import * as icons from "lucide-react";
import * as weatherlyUi from "@weatherly/ui";
import * as handoffContracts from "@weatherly/platform/handoff-contracts";
import * as dataModule from "../../apps/web/app/(workspace)/workspace/_components/data";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import type { PortalFile } from "../../apps/web/app/(portal)/portal/_views/portal-model";

const ui = {
  responses: {} as Record<string, unknown>,
  paths: [] as string[],
  obligations: [] as unknown[],
  fallback: {
    data: null,
    loading: false,
    error: "",
    refresh: async () => {},
  } as Record<string, unknown>,
};
const dataAdapter = {
  ...dataModule,
  useData: (path: string | null) => {
    if (!path) return ui.fallback;
    ui.paths.push(path);
    return ui.responses[path] || ui.fallback;
  },
  mutate: vi.fn(),
};
// The Next app intentionally preserves JSX in its nearest tsconfig. Compile
// the actual view source for Node without changing that application setting.
// Real React renders these views; only network data and stylesheet names differ.
function loadView(path: string): Record<string, unknown> {
  const compiled = ts.transpileModule(readFileSync(resolve(path), "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", compiled.outputText)((name: string) => {
    if (name === "react") return React;
    if (name.endsWith("/hto-operations/model") || (name === "./model" && path.includes("/hto-operations/"))) return closingModel;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "next/link") return { __esModule: true, default: Link };
    if (name === "next/image") return { __esModule: true, default: Image };
    if (name === "next/navigation") return { usePathname: () => "/account" };
    if (name === "lucide-react") return icons;
    if (name === "@weatherly/ui") return weatherlyUi;
    if (name === "@weatherly/platform/handoff-contracts") return handoffContracts;
    if (name.endsWith("/_components/data")) return dataAdapter;
    if (name === "./useLiveData" || name.endsWith("/_components/useLiveData"))
      return { useLiveData: dataAdapter.useData };
    if (name === "./useFeeObligations")
      return {
        useFeeObligations(enabled: boolean) {
          if (enabled) ui.paths.push("/api/v1/billing/account/obligations");
          return {
            data: enabled ? ui.obligations : [],
            loading: false,
            error: false,
            retry() {},
          };
        },
      };
    if (name.endsWith(".module.css"))
      return {
        __esModule: true,
        default: new Proxy({}, { get: (_target, key) => String(key) }),
      };
    if (name.startsWith(".")) {
      const source = resolve(dirname(path), name);
      const target = [source + ".tsx", source + ".ts"].find(existsSync);
      if (target) return loadView(target);
    }
    throw new Error(`Unexpected account view dependency ${name}`);
  }, exports);
  return exports;
}
const historyViews = loadView(
  "apps/web/app/(account)/account/AccountHistory.tsx",
);
const PaymentHistory = historyViews.PaymentHistory as ComponentType<{
  coordinator: boolean;
}>;
const TransactionHistory = historyViews.TransactionHistory as ComponentType<{
  coordinator: boolean;
  business?: string;
}>;
const AccountPage = loadView("apps/web/app/(account)/account/page.tsx")
  .default as ComponentType;
const ClientFile = loadView(
  "apps/web/app/(portal)/portal/_views/ClientFile.tsx",
).ClientFile as ComponentType<{ file: PortalFile }>;
const { readFeeObligations } = loadView(
  "apps/web/app/(account)/account/useFeeObligations.ts",
) as typeof import("../../apps/web/app/(account)/account/useFeeObligations");

// This independent suite deliberately exceeds the old 200-row list cap. Vitest's
// configuration refuses non-local databases and database names without _test.
const prefix = `account-check-${randomUUID()}`;
const stages = [
  "listing",
  "under_contract",
  "closing",
  "closed",
  "terminated",
  "archived",
] as const;
const actors = Object.fromEntries(
  ["owner", "agent", "other", "client", "empty", "revoked"].map((name) => [
    name,
    {
      id: `${prefix}-${name}`,
      name: `Synthetic ${name}`,
      email: `${prefix}-${name}@example.test`,
      role:
        name === "owner"
          ? "coordinator"
          : name === "client"
            ? "client"
            : "agent",
      sessionId: `${prefix}-session`,
    },
  ]),
) as Record<
  "owner" | "agent" | "other" | "client" | "empty" | "revoked",
  Principal
>;
const mid = (n: string | number) =>
  `${prefix}-matter-${String(n).padStart(3, "0")}`;
const pid = (n: string | number) =>
  `${prefix}-payment-${String(n).padStart(3, "0")}`;
const ownedIds = Array.from({ length: 211 }, (_, n) => mid(n));
const allowedIds = [...ownedIds, mid("delegated")];
const savedEnv = Object.fromEntries(
  [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_ACCOUNT_ID",
    "STRIPE_ACCOUNT_OWNER",
    "STRIPE_MODE",
    "MCP_ENABLED",
    "MCP_APPROVED_CLIENTS_JSON",
  ].map((k) => [k, process.env[k]]),
);

function errors(app: express.Express) {
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(
          error instanceof HttpError
            ? error.status
            : error instanceof ZodError
              ? 422
              : 500,
        )
        .json(
          error instanceof ZodError
            ? { error: { code: "INVALID_INPUT" } }
            : sanitizeError(error),
        );
    },
  );
}
function app() {
  const result = express();
  result.use(express.json());
  // Session authentication is substituted; persisted role, revocation and agent
  // agreement/override checks still run through the production middleware.
  const auth = {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const actor = Object.values(actors).find(
          (a) => a.id === headers.get("synthetic-session"),
        );
        return actor
          ? { user: { id: actor.id }, session: { id: actor.sessionId } }
          : null;
      },
    },
  } as unknown as Parameters<typeof sessionMiddleware>[0];
  result.use("/api/v1", sessionMiddleware(auth));
  result.use("/api/v1/billing", createBillingRouter());
  errors(result);
  return result;
}
function get(path: string, actor = actors.agent) {
  return request(app())
    .get(`/api/v1/billing/account/${path}`)
    .set("synthetic-session", actor.id);
}
function payment(
  name: string | number,
  data: Partial<Prisma.PaymentOrderCreateManyInput> = {},
): Prisma.PaymentOrderCreateManyInput {
  return {
    id: pid(name),
    matterId: ownedIds[0],
    createdById: actors.owner.id,
    idempotencyKey: pid(name),
    amountCents: 100,
    currency: "USD",
    status: "pending",
    kind: "service",
    snapshot: { name: "Synthetic service", secret: "PRIVATE-SNAPSHOT" },
    details: {
      paymentEnvironment: "test",
      secret: "PRIVATE-PROVIDER",
      refundRequests: [{ reason: "PRIVATE-REFUND-REASON" }],
    },
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...data,
  };
}
beforeAll(async () => {
  for (const name of [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_ACCOUNT_ID",
    "STRIPE_ACCOUNT_OWNER",
  ])
    delete process.env[name];
  process.env.STRIPE_MODE = "test";
  await prisma.user.createMany({
    data: Object.values(actors).map((a) => ({
      id: a.id,
      name: a.name,
      email: a.email,
      role: a.role,
      twoFactorEnabled: true,
    })),
  });
  await prisma.auditEvent.createMany({
    data: Object.values(actors)
      .filter((a) => a.role === "agent")
      .map((a) => ({
        actorId: actors.owner.id,
        entityId: a.id,
        entityType: "User",
        action: "agent.access_override",
      })),
  });
  await prisma.auditEvent.create({
    data: {
      actorId: actors.owner.id,
      entityId: actors.revoked.id,
      entityType: "User",
      action: "identity.access_revoked",
    },
  });
  await prisma.matter.createMany({
    data: [
      ...ownedIds.map((id, n) => ({
        id,
        title: `Account synthetic ${String(n).padStart(3, "0")}`,
        propertyAddress: `${n} Synthetic History Lane`,
        side: n % 2 ? "seller" : "buyer",
        packageCode: "essentials",
        stage: stages[n % stages.length],
        agentId: actors.agent.id,
        details: { secret: "PRIVATE-INTAKE" },
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(n / 3))),
        updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, 211 - n)),
      })),
      ...["delegated", "foreign", "revoked", "revoked-user"].map((n) => ({
        id: mid(n),
        title: `Synthetic ${n}`,
        propertyAddress: `Synthetic ${n} address`,
        side: "buyer",
        packageCode: "essentials",
        stage: "archived",
        agentId: n === "revoked-user" ? actors.revoked.id : actors.other.id,
        details: { secret: "PRIVATE-INTAKE" },
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })),
    ],
  });
  await prisma.matterParticipant.createMany({
    data: [
      { matterId: mid("delegated"), userId: actors.agent.id, role: "agent" },
      {
        matterId: mid("revoked"),
        userId: actors.agent.id,
        role: "agent",
        revokedAt: new Date(),
      },
      { matterId: ownedIds[0], userId: actors.client.id, role: "client" },
    ],
  });
  await prisma.paymentOrder.createMany({
    data: [
      ...Array.from({ length: 205 }, (_, n) =>
        payment(n, n === 1 ? { stripeSessionId: `${pid(n)}-session` } : {}),
      ),
      payment("paid", { status: "paid", amountCents: 37500 }),
      payment("partial", {
        status: "partially_refunded",
        amountCents: 47500,
        details: { paymentEnvironment: "test", refundedCents: 1000 },
      }),
      payment("refunded", {
        status: "refunded",
        amountCents: 62500,
        details: { paymentEnvironment: "test", refundedCents: 62500 },
      }),
      payment("disputed", { status: "disputed", amountCents: 9000 }),
      payment("legacy-partial", {
        status: "partially_refunded",
        amountCents: 5000,
      }),
      payment("live-cad", {
        status: "paid",
        amountCents: 20000,
        currency: "CAD",
        details: { paymentEnvironment: "live" },
      }),
      payment("unknown", {
        status: "paid",
        amountCents: 3000,
        details: { private: "PRIVATE-PROVIDER" },
      }),
      payment("creating", { status: "creating", amountCents: 1200 }),
      payment("failed", { status: "failed", amountCents: 4444 }),
      payment("expired", { status: "expired", amountCents: 5555 }),
      payment("redirect", {
        amountCents: 47500,
        details: {
          paymentEnvironment: "test",
          checkoutSuccess: true,
          redirect: "success",
          payment_status: "paid",
        },
      }),
      payment("foreign", {
        matterId: mid("foreign"),
        status: "paid",
        amountCents: 99999999,
      }),
      payment("revoked", {
        matterId: mid("revoked"),
        status: "paid",
        amountCents: 88888888,
      }),
      payment("delegated", { matterId: mid("delegated") }),
    ],
  });
}, 30000);
afterAll(async () => {
  vi.restoreAllMocks();
  await prisma.assistantGrant.deleteMany({
    where: { userId: actors.owner.id },
  });
  await prisma.assistantClient.deleteMany({ where: { id: prefix } });
  await prisma.paymentOrder.deleteMany({
    where: { id: { startsWith: prefix } },
  });
  await prisma.matter.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.auditEvent.deleteMany({
    where: { actorId: { in: Object.values(actors).map((a) => a.id) } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: Object.values(actors).map((a) => a.id) } },
  });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("independent account transaction history", () => {
  it("includes legacy closing files in agents' under-contract filter while retaining coordinator stages", async () => {
    const page = await listAccountTransactions(actors.agent, {
      stage: "under_contract",
      limit: 100,
    });
    const expected = await prisma.matter.count({
      where: {
        id: { in: allowedIds },
        stage: { in: ["under_contract", "closing"] },
      },
    });
    expect(page.total).toBe(expected);
    expect(page.items).toHaveLength(expected);
    expect(page.items.some((row) => row.stage === "closing")).toBe(true);
    expect(
      page.items.every((row) =>
        ["under_contract", "closing"].includes(row.stage),
      ),
    ).toBe(true);
    expect(page.summary.total).toBe(212);
    const coordinator = await listAccountTransactions(actors.owner, {
      stage: "under_contract",
      limit: 100,
    });
    expect(coordinator.total).toBe(
      await prisma.matter.count({ where: { stage: "under_contract" } }),
    );
    expect(
      coordinator.items.every((row) => row.stage === "under_contract"),
    ).toBe(true);
  });
  it("walks every authorized transaction beyond the old 200 cap exactly once, including every retained stage", async () => {
    const expected = await prisma.matter.findMany({
      where: { id: { in: allowedIds } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, stage: true },
    });
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listAccountTransactions(actors.agent, {
        limit: 37,
        cursor,
      });
      expect(page.total).toBe(212);
      expect(page.summary.total).toBe(212);
      expect(page.items.length).toBeLessThanOrEqual(37);
      found.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor || undefined;
      expect(found.length).toBeLessThanOrEqual(212);
    } while (cursor);
    expect(found).toEqual(expected.map((r) => r.id));
    expect(new Set(found).size).toBe(212);
    const first = await listAccountTransactions(actors.agent, { limit: 1 });
    for (const stage of stages)
      expect(first.summary.stages[stage]).toBe(
        expected.filter((r) => r.stage === stage).length,
      );
  });
  it("filters the complete authorized history by case-insensitive address/title, stage and side without shrinking all-history totals", async () => {
    const page = await listAccountTransactions(actors.agent, {
      q: "SYNTHETIC HISTORY LANE",
      stage: "closed",
      side: "seller",
      limit: 100,
    });
    const expected = await prisma.matter.count({
      where: { id: { in: ownedIds }, stage: "closed", side: "seller" },
    });
    expect(page.total).toBe(expected);
    expect(page.items).toHaveLength(expected);
    expect(
      page.items.every((r) => r.stage === "closed" && r.side === "seller"),
    ).toBe(true);
    expect(page.summary.total).toBe(212);
    const title = await listAccountTransactions(actors.agent, {
      q: "ACCOUNT SYNTHETIC 210",
    });
    expect(title.items.map((r) => r.id)).toEqual([mid(210)]);
  });
  it("rejects foreign and revoked cursor anchors and immediately removes revoked participant access", async () => {
    for (const cursor of [mid("foreign"), mid("revoked"), mid("missing")])
      await expect(
        listAccountTransactions(actors.agent, { cursor }),
      ).rejects.toMatchObject({ status: 404 });
    await prisma.matterParticipant.update({
      where: {
        matterId_userId: {
          matterId: mid("delegated"),
          userId: actors.agent.id,
        },
      },
      data: { revokedAt: new Date() },
    });
    try {
      const page = await listAccountTransactions(actors.agent);
      expect(page.total).toBe(211);
      await expect(
        listAccountTransactions(actors.agent, { cursor: mid("delegated") }),
      ).rejects.toMatchObject({ status: 404 });
      expect((await listAccountPayments(actors.agent)).total).toBe(216);
    } finally {
      await prisma.matterParticipant.update({
        where: {
          matterId_userId: {
            matterId: mid("delegated"),
            userId: actors.agent.id,
          },
        },
        data: { revokedAt: null },
      });
    }
  });
  it("uses narrow projections, exposes honest empty results, and rejects invalid filters instead of accepting arbitrary statuses", async () => {
    const full = await listAccountTransactions(actors.agent);
    expect(JSON.stringify(full)).not.toMatch(
      /PRIVATE-|details|agentId|participants|tasks|notes/,
    );
    const empty = await listAccountTransactions(actors.empty);
    expect(empty).toMatchObject({
      items: [],
      total: 0,
      nextCursor: null,
      summary: { total: 0 },
    });
    expect(
      (
        await listAccountTransactions(actors.agent, {
          q: "no synthetic match exists",
        })
      ).items,
    ).toEqual([]);
    for (const query of [
      { limit: 101 },
      { limit: 0 },
      { stage: "cancelled" },
      { side: "both" },
    ])
      await expect(
        listAccountTransactions(actors.agent, query as never),
      ).rejects.toBeInstanceOf(ZodError);
  });
});

describe("independent persisted account payments", () => {
  it("walks all authorized payments beyond 200 exactly once with complete summary counts", async () => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listAccountPayments(actors.agent, {
        limit: 29,
        cursor,
      });
      expect(page.total).toBe(217);
      expect(page.summary.total).toBe(217);
      ids.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor || undefined;
      expect(ids.length).toBeLessThanOrEqual(217);
    } while (cursor);
    expect(new Set(ids).size).toBe(217);
    expect(ids).not.toContain(pid("foreign"));
    expect(ids).not.toContain(pid("revoked"));
    const expected = await prisma.paymentOrder.findMany({
      where: { matterId: { in: allowedIds } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    expect(ids).toEqual(expected.map((r) => r.id));
  });
  it("keeps currencies and test/live/unknown evidence separate and never treats a redirect as paid", async () => {
    const result = await listAccountPayments(actors.agent, { limit: 100 });
    const usd = result.summary.currencies.find(
      (r) => r.environment === "test" && r.currency === "USD",
    )!;
    expect(usd).toMatchObject({
      paidCents: 84000,
      pendingCents: 69300,
      refundedCents: 63500,
      disputedCents: 9000,
      unknownRefundCount: 1,
    });
    expect(
      result.summary.currencies.find(
        (r) => r.environment === "live" && r.currency === "CAD",
      ),
    ).toMatchObject({ paidCents: 20000 });
    expect(
      result.summary.currencies.find(
        (r) => r.environment === "unknown" && r.currency === "USD",
      ),
    ).toMatchObject({ paidCents: 3000 });
    const redirect = await listAccountPayments(actors.agent, {
      q: "Synthetic History Lane",
      status: "pending",
      limit: 100,
    });
    expect(redirect.items.find((r) => r.id === pid("redirect"))?.status).toBe(
      "pending",
    );
    expect(result.provider).toMatchObject({
      configured: false,
      environment: "test",
    });
  });
  it("filters all payment rows while preserving complete, unfiltered summary totals and hides implementation/provider fields", async () => {
    const live = await listAccountPayments(actors.agent, {
      environment: "live",
      status: "paid",
      q: "SYNTHETIC",
      limit: 100,
    });
    expect(live.total).toBe(1);
    expect(live.items.map((r) => r.id)).toEqual([pid("live-cad")]);
    expect(live.summary.total).toBe(217);
    expect(JSON.stringify(live)).not.toMatch(
      /PRIVATE-|snapshot|stripeSessionId|stripePaymentIntentId|idempotencyKey|createdById|refundRequests/,
    );
    const none = await listAccountPayments(actors.empty);
    expect(none).toMatchObject({
      items: [],
      total: 0,
      nextCursor: null,
      summary: { total: 0, currencies: [] },
      provider: { configured: false },
    });
    for (const cursor of [pid("foreign"), pid("revoked"), pid("missing")])
      await expect(
        listAccountPayments(actors.agent, { cursor }),
      ).rejects.toMatchObject({ status: 404 });
  });
  it("denies checkout retrieval across permission boundaries and makes no provider call while unconfigured", async () => {
    const provider = vi.fn();
    for (const id of [pid("foreign"), pid("revoked")])
      await expect(
        resumeAccountPayment(actors.agent, id, provider),
      ).rejects.toMatchObject({ status: 404 });
    expect(provider).not.toHaveBeenCalled();
    await expect(
      resumeAccountPayment(actors.client, pid("paid"), provider),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      resumeAccountPayment(actors.agent, pid(1)),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("keeps unsettled refund reservations distinct and treats invalid legacy refund amounts as unknown", async () => {
    const temporary = [
      payment("reserved-check", {
        status: "paid",
        amountCents: 12000,
        details: {
          paymentEnvironment: "test",
          refundRequests: [
            { status: "reserved", amountCents: 2000, reason: "PRIVATE-REASON" },
            { status: "succeeded", amountCents: 1000, accounted: false },
            { status: "succeeded", amountCents: 1500, accounted: true },
            { status: "failed", amountCents: 9000 },
            { status: "canceled", amountCents: 9000 },
          ],
        },
      }),
      ...[-1, 999999, "1000"].map((value, n) =>
        payment(`invalid-refund-${n}`, {
          status: "partially_refunded",
          amountCents: 47500,
          details: { paymentEnvironment: "test", refundedCents: value },
        }),
      ),
    ];
    await prisma.paymentOrder.createMany({ data: temporary });
    try {
      const result = await listAccountPayments(actors.agent, {
        limit: 100,
        q: "reserved-check",
      });
      expect(result.items[0]).toMatchObject({
        status: "paid",
        refundedCents: 0,
        pendingRefundCents: 3000,
      });
      const usd = result.summary.currencies.find(
        (r) => r.environment === "test" && r.currency === "USD",
      )!;
      expect(usd).toMatchObject({
        paidCents: 96000,
        refundedCents: 63500,
        pendingRefundCents: 3000,
        unknownRefundCount: 4,
      });
      const invalid = await listAccountPayments(actors.agent, {
        q: "invalid-refund",
        limit: 100,
      });
      expect(invalid.items).toHaveLength(3);
      expect(invalid.items.every((r) => r.refundedCents === null)).toBe(true);
      expect(JSON.stringify(result)).not.toContain("PRIVATE-");
    } finally {
      await prisma.paymentOrder.deleteMany({
        where: { id: { in: temporary.map((r) => r.id!) } },
      });
    }
  });

  it("resumes only matching open provider checkouts, never creates an order, and rechecks races", async () => {
    const base = {
      id: `${pid(1)}-session`,
      metadata: { paymentOrderId: pid(1) },
      livemode: false,
      amount_total: 100,
      currency: "usd",
      status: "open",
      url: "https://checkout.stripe.com/c/pay/synthetic-only",
    };
    let evidence: typeof base = { ...base };
    const retrieve = vi.fn(async () => evidence);
    const provider = vi.fn(
      async () => ({ checkout: { sessions: { retrieve } } }) as never,
    );
    const before = await prisma.paymentOrder.count({
      where: { id: { startsWith: prefix } },
    });
    expect(
      await resumeAccountPayment(actors.agent, pid(1), provider),
    ).toMatchObject({ id: pid(1), status: "pending", url: base.url });
    expect(retrieve).toHaveBeenCalledWith(base.id);
    expect(
      await prisma.paymentOrder.count({
        where: { id: { startsWith: prefix } },
      }),
    ).toBe(before);
    expect(
      (await prisma.paymentOrder.findUniqueOrThrow({ where: { id: pid(1) } }))
        .status,
    ).toBe("pending");
    for (const change of [
      { id: "foreign-session" },
      { metadata: { paymentOrderId: pid("foreign") } },
      { livemode: true },
      { amount_total: 101 },
      { currency: "cad" },
      { status: "complete" },
      { url: "http://checkout.stripe.com/c/pay/unsafe" },
      { url: "https://checkout.stripe.com.evil.test/c/pay/unsafe" },
    ]) {
      evidence = { ...base, ...change };
      await expect(
        resumeAccountPayment(actors.agent, pid(1), provider),
      ).rejects.toMatchObject({ status: 409 });
    }
    evidence = { ...base };
    retrieve.mockImplementationOnce(async () => {
      await prisma.paymentOrder.update({
        where: { id: pid(1) },
        data: { status: "paid" },
      });
      return evidence;
    });
    try {
      await expect(
        resumeAccountPayment(actors.agent, pid(1), provider),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await prisma.paymentOrder.update({
        where: { id: pid(1) },
        data: { status: "pending" },
      });
    }
    const delegated = payment("resume-delegated", {
      matterId: mid("delegated"),
      stripeSessionId: `${pid("resume-delegated")}-session`,
    });
    await prisma.paymentOrder.create({ data: delegated });
    retrieve.mockImplementationOnce(async () => {
      await prisma.matterParticipant.update({
        where: {
          matterId_userId: {
            matterId: mid("delegated"),
            userId: actors.agent.id,
          },
        },
        data: { revokedAt: new Date() },
      });
      return {
        ...base,
        id: delegated.stripeSessionId!,
        metadata: { paymentOrderId: delegated.id! },
      };
    });
    try {
      await expect(
        resumeAccountPayment(actors.agent, delegated.id!, provider),
      ).rejects.toMatchObject({ status: 404 });
    } finally {
      await prisma.matterParticipant.update({
        where: {
          matterId_userId: {
            matterId: mid("delegated"),
            userId: actors.agent.id,
          },
        },
        data: { revokedAt: null },
      });
      await prisma.paymentOrder.delete({ where: { id: delegated.id } });
    }
  });
});

describe("independent account HTTP and MCP boundaries", () => {
  it("requires sessions, current access, agreement eligibility and a financial role", async () => {
    for (const path of ["transactions", "payments"]) {
      await request(app()).get(`/api/v1/billing/account/${path}`).expect(401);
      await get(path, actors.client).expect(403);
      await get(path, actors.revoked).expect(403);
      const ok = await get(path).query({ limit: 100 }).expect(200);
      expect(ok.body.total).toBe(path === "transactions" ? 212 : 217);
      expect(JSON.stringify(ok.body)).not.toMatch(/PRIVATE-|99999999|88888888/);
    }
    await prisma.auditEvent.deleteMany({
      where: { entityId: actors.empty.id, action: "agent.access_override" },
    });
    await get("transactions", actors.empty).expect(403);
  });
  it("returns validation errors and sanitized failures, preserving empty and provider-unconfigured responses", async () => {
    await get("transactions").query({ limit: 101 }).expect(422);
    await get("payments").query({ environment: "production" }).expect(422);
    await get("payments").query({ status: "checkout-success" }).expect(422);
    const empty = await get("transactions")
      .query({ q: "no match anywhere" })
      .expect(200);
    expect(empty.body).toMatchObject({ items: [], total: 0 });
    const fail = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValueOnce(new Error("PRIVATE-DATABASE-CREDENTIAL"));
    try {
      const response = await get("transactions").expect(500);
      expect(response.body.error.code).toBe("INTERNAL_ERROR");
      expect(JSON.stringify(response.body)).not.toContain("PRIVATE-");
    } finally {
      fail.mockRestore();
    }
  });
  it("makes read-only account history available through authenticated MCP, then rejects revoked and disabled access", async () => {
    const token = `${prefix}-mcp-token`;
    const evidence = `${prefix}: isolated synthetic acceptance fixture; no real provider approval`;
    const redirectUris = ["https://synthetic-account.example.test/callback"];
    process.env.MCP_ENABLED = "true";
    process.env.MCP_APPROVED_CLIENTS_JSON = JSON.stringify([
      { id: prefix, redirectUris, evidenceHash: hashToken(evidence) },
    ]);
    await prisma.assistantClient.create({
      data: {
        id: prefix,
        name: "Synthetic account checker",
        approved: true,
        complianceEvidence: evidence,
        approvedById: actors.owner.id,
        redirectUris,
      },
    });
    const grant = await prisma.assistantGrant.create({
      data: {
        userId: actors.owner.id,
        name: "Synthetic account read",
        tokenHash: hashToken(token),
        scopes: ["weatherly:read"],
        approvedClient: true,
        complianceEvidence: evidence,
        clientId: prefix,
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const server = express();
    server.use(express.json());
    server.use("/api/mcp", createMcpRouter());
    errors(server);
    const call = (name: string, bearer = token) =>
      request(server)
        .post("/api/mcp")
        .set("Authorization", `Bearer ${bearer}`)
        .set("Accept", "application/json, text/event-stream")
        .send({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { q: "Synthetic", limit: 100 } },
        });
    for (const name of ["list_account_transactions", "list_account_payments"]) {
      const response = await call(name).expect(200);
      expect(response.body.result.isError).not.toBe(true);
      const data = JSON.parse(response.body.result.content[0].text);
      expect(data.total).toBeGreaterThan(200);
      expect(data.nextCursor).toBeTruthy();
      expect(JSON.stringify(data)).not.toMatch(
        /PRIVATE-|snapshot|idempotencyKey/,
      );
    }
    await call("list_account_payments", "invalid-synthetic-token").expect(401);
    await prisma.assistantGrant.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });
    await call("list_account_payments").expect(401);
    process.env.MCP_ENABLED = "false";
    await call("list_account_payments").expect(503);
  });
});

describe("independent account view states", () => {
  function state(data: unknown = null, loading = false, error = "") {
    ui.paths = [];
    ui.responses = {};
    ui.obligations = [];
    ui.fallback = { data, loading, error, refresh: async () => {} };
  }
  it("removes Listing from all status filters and keeps the coordinator Closing filter", () => {
    state({
      items: [
        {
          id: "synthetic-legacy-closing",
          title: "Synthetic closing file",
          propertyAddress: "1 Synthetic Lane",
          side: "buyer",
          stage: "closing",
          packageCode: "essentials",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-02T00:00:00Z",
        },
      ],
      total: 1,
      nextCursor: null,
      summary: { total: 1, stages: { closing: 1 } },
    });
    for (const business of ["hto", "weatherly", undefined]) {
      const output = renderToStaticMarkup(
        createElement(TransactionHistory, { coordinator: false, business }),
      );
      expect(output).not.toContain('<option value="closing">');
      expect(output).not.toContain('<option value="listing">');
      expect(output).toContain(">Under contract</span>");
      expect(output).not.toContain(">Closing</span>");
      expect(output).toContain(
        'href="/portal/transactions/synthetic-legacy-closing"',
      );
    }
    const coordinator = renderToStaticMarkup(
      createElement(TransactionHistory, { coordinator: true }),
    );
    expect(coordinator).not.toContain('<option value="listing">');
    expect(coordinator).toContain('<option value="closing">');
    expect(coordinator).toContain(">Closing</span>");
  });
  it("announces loading and errors and offers clear recovery and honest empty states", () => {
    state(null, true);
    const loading = renderToStaticMarkup(
      createElement(TransactionHistory, { coordinator: false }),
    );
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading your transaction history");
    state(null, false, "Synthetic connection failure");
    const failure = renderToStaticMarkup(
      createElement(PaymentHistory, { coordinator: false }),
    );
    expect(failure).toContain('role="alert"');
    expect(failure).toContain("Synthetic connection failure");
    expect(failure).toContain("Try again");
    state({
      items: [],
      total: 0,
      nextCursor: null,
      summary: { total: 0, stages: {} },
    });
    expect(
      renderToStaticMarkup(
        createElement(TransactionHistory, { coordinator: false }),
      ),
    ).toContain("No transactions yet");
    state({
      items: [],
      total: 0,
      nextCursor: null,
      summary: { total: 0, statuses: {}, currencies: [] },
      provider: { configured: false, environment: "test" },
    });
    const emptyPayments = renderToStaticMarkup(
      createElement(PaymentHistory, { coordinator: false }),
    );
    expect(emptyPayments).toContain("No payment records yet");
    expect(emptyPayments).toContain("Online payments are not available yet");
    expect(emptyPayments).not.toContain("Continue payment");
  });
  it("renders accessible table headers, complete-history counts, permitted detail links and explicit currency/mode labels", () => {
    state({
      items: [
        {
          id: "synthetic-matter",
          title: "Synthetic archived transaction",
          propertyAddress: "1 Synthetic Lane",
          side: "seller",
          stage: "archived",
          packageCode: "essentials",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-02T00:00:00Z",
        },
      ],
      total: 1,
      nextCursor: null,
      summary: { total: 212, stages: { closed: 35, archived: 36 } },
    });
    const transactions = renderToStaticMarkup(
      createElement(TransactionHistory, { coordinator: false }),
    );
    expect(transactions).toContain("<caption");
    expect(transactions).toContain('scope="col"');
    expect(transactions).toContain(
      'href="/portal/transactions/synthetic-matter"',
    );
    expect(transactions).toContain(
      'aria-label="Transaction history pagination"',
    );
    expect(transactions).toContain("212");
    state({
      items: [
        {
          id: "synthetic-payment",
          matterId: "synthetic-matter",
          matterTitle: "Synthetic",
          propertyAddress: "1 Synthetic Lane",
          kind: "service",
          description: "Synthetic service",
          amountCents: 20000,
          currency: "CAD",
          status: "paid",
          environment: "live",
          refundedCents: 0,
          pendingRefundCents: 0,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-02T00:00:00Z",
          checkoutAvailable: false,
        },
      ],
      total: 1,
      nextCursor: null,
      summary: {
        total: 217,
        statuses: { paid: 1 },
        currencies: [
          {
            environment: "live",
            currency: "CAD",
            paidCents: 20000,
            pendingCents: 0,
            refundedCents: 0,
            pendingRefundCents: 0,
            disputedCents: 0,
            unknownRefundCount: 0,
          },
        ],
      },
      provider: { configured: false, environment: "test" },
    });
    const payments = renderToStaticMarkup(
      createElement(PaymentHistory, { coordinator: false }),
    );
    expect(payments).toContain("CAD");
    expect(payments).toContain("200.00");
    expect(payments).toContain("Live payments");
    expect(payments).toContain("Payment recorded");
    expect(payments).not.toContain("Continue payment");
  });
  it("retains client profile/security while making no history or billing request", () => {
    state();
    ui.responses = {
      "/api/v1/session": {
        data: {
          user: {
            id: "synthetic-client",
            role: "client",
            name: "Synthetic client",
          },
        },
        loading: false,
        error: "",
        refresh: async () => {},
      },
      "/api/v1/profile": {
        data: {
          name: "Synthetic client",
          email: "synthetic-client@example.test",
        },
        loading: false,
        error: "",
        refresh: async () => {},
      },
    };
    const output = renderToStaticMarkup(createElement(AccountPage));
    expect(output).toContain("Your profile");
    expect(output).toContain("Account security");
    expect(output).not.toContain("All transactions");
    expect(output).not.toContain("Payment history");
    expect(
      ui.paths.some(
        (path) => path.includes("billing") || path.includes("transactions"),
      ),
    ).toBe(false);
  });
  it("shows a historical quoted gift without creating a service charge", () => {
    state();
    ui.responses = {
      "/api/v1/session": {
        ...ui.fallback,
        data: {
          user: {
            id: "synthetic-hto",
            role: "agent",
            business: "hto",
            name: "Synthetic HTO",
          },
        },
      },
      "/api/v1/profile": {
        ...ui.fallback,
        data: {
          name: "Synthetic HTO",
          email: "hto@example.test",
          phone: "555-0102",
        },
      },
    };
    const empty = renderToStaticMarkup(createElement(AccountPage));
    expect(empty).not.toContain("Upcoming payments");
    expect(empty).toContain('href="#payments"');
    ui.obligations = [
      {
        matterId: "synthetic-hto-file",
        propertyAddress: "18 Synthetic Lane",
        service: null,
        gift: {
          name: "Closing planter",
          amountCents: 4500,
          currency: "USD",
          status: "quoted",
          paidAt: null,
        },
      },
    ];
    const gift = renderToStaticMarkup(createElement(AccountPage));
    expect(gift).toContain('href="#upcoming-payments"');
    expect(gift).toContain("Closing gift");
    expect(gift).toContain("Closing planter");
    expect(gift).toContain("$45");
    expect(gift).not.toContain("Due at closing");
    expect(gift).toContain("555-0102");
  });
});

describe("portal refresh and appointment regressions", () => {
  it("completes pagination through an empty page and rejects a partially successful refresh", async () => {
    const signal = new AbortController().signal;
    const obligation = {
      matterId: "synthetic-hto-file",
      propertyAddress: "18 Synthetic Lane",
      service: null,
      gift: {
        name: "Closing planter",
        amountCents: 4500,
        currency: "USD",
        status: "quoted",
        paidAt: null,
      },
    };
    const fetchPage = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchPage);
    try {
      fetchPage
        .mockResolvedValueOnce(Response.json({ items: [], nextCursor: "next" }))
        .mockResolvedValueOnce(
          Response.json({ items: [obligation], nextCursor: null }),
        );
      await expect(readFeeObligations(signal)).resolves.toEqual([obligation]);
      expect(fetchPage).toHaveBeenNthCalledWith(
        2,
        "/api/v1/billing/account/obligations?limit=100&cursor=next",
        { credentials: "include", cache: "no-store", signal },
      );

      fetchPage
        .mockResolvedValueOnce(
          Response.json({ items: [obligation], nextCursor: "next" }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      await expect(readFeeObligations(signal)).rejects.toThrow(
        "Could not open payment obligations.",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the entered closing wording in the active client header and keeps actual closed dates", () => {
    const task = {
      id: "closing-label",
      stepKey: "closing",
      title: "Closing",
      status: "pending",
      dueDate: "2026-08-30",
      dateLabel: "on or before 8/30/26",
    };
    const render = (stage: string, closedOn?: string) =>
      renderToStaticMarkup(
        createElement(ClientFile, {
          file: {
            id: "closing-label-file",
            propertyAddress: "Synthetic Lane",
            stage,
            closedOn,
            tasks: [task],
          },
        }),
      );
    expect(render("under_contract")).toContain(
      "<strong>on or before 8/30/26</strong>",
    );
    expect(render("closed", "2026-08-29")).toMatch(
      /<strong>[^<]*Aug 29<\/strong>/,
    );
  });

  it.each([
    ["closing", "Closing"],
    ["final_walkthrough", "Final Walkthrough"],
  ])(
    "keeps the contract date and details fallback for a place-only %s",
    (stepKey, title) => {
      const task = {
        id: "appointment",
        stepKey,
        title,
        status: "open",
        dueDate: "2026-11-22",
        scheduled: true,
        appointmentAt: null,
        appointmentPlace: "Synthetic Title Office",
      };
      const render = (appointmentAt: string | null) =>
        renderToStaticMarkup(
          createElement(ClientFile, {
            file: {
              id: "synthetic-sale",
              propertyAddress: "18 Synthetic Lane",
              stage: "under_contract",
              tasks: [{ ...task, appointmentAt }],
            },
          }),
        );
      const fallback = render(null);
      expect(fallback).toContain("By 11/22/26");
      expect(fallback.match(/Scheduled details to come/g)).toHaveLength(1);
      expect(fallback).not.toContain("Scheduled for");

      const scheduled = render("2026-11-23T16:00:00Z");
      expect(scheduled).not.toContain("Scheduled details to come");
      expect(
        scheduled.match(
          /Scheduled for Mon, Nov 23 at 11:00 AM · Synthetic Title Office/g,
        ),
      ).toHaveLength(1);
    },
  );
});

describe("portal not-needed grouping and shared contact details", () => {
  const PortalTimeline = loadView(
    "apps/web/app/(portal)/portal/_views/PortalTimeline.tsx",
  )
    .PortalTimeline as typeof import("../../apps/web/app/(portal)/portal/_views/PortalTimeline").PortalTimeline;
  const PortalPeople = loadView(
    "apps/web/app/(portal)/portal/_views/PortalPeople.tsx",
  )
    .PortalPeople as typeof import("../../apps/web/app/(portal)/portal/_views/PortalPeople").PortalPeople;
  const tasks = [
    {
      id: "active",
      title: "Home Inspections",
      status: "pending",
      dueDate: "2026-11-28",
      dateLabel: "on or before 11/28/26",
      note: "Shared step note",
    },
    { id: "skipped", title: "Attorney Review", status: "not_applicable" },
    { id: "done", title: "Remedies", status: "completed" },
    { id: "legacy-skipped", title: "HOA Review", status: "not_needed" },
  ];
  it("folds both not-needed statuses below the unchanged agent timeline, without granting editing controls", () => {
    const html = renderToStaticMarkup(createElement(PortalTimeline, { tasks }));
    const [active, folded] = html.split('<details class="notNeeded">');
    expect(active).toContain("Home Inspections");
    expect(active).toContain("on or before 11/28/26");
    expect(active).toContain("Shared step note");
    expect(active).toContain("Remedies");
    expect(active).not.toContain("Attorney Review");
    expect(active).not.toContain("HOA Review");
    expect(folded).toContain("2 not needed");
    expect(folded).toContain("Attorney Review");
    expect(folded).toContain("HOA Review");
    expect(html).not.toMatch(/<details[^>]*\bopen/);
    expect(html).not.toMatch(/<button|<input/);
  });
  it("supports all-skipped and empty agent timelines and leaves client filtering unchanged", () => {
    const skipped = renderToStaticMarkup(
      createElement(PortalTimeline, { tasks: [tasks[1]] }),
    );
    expect(skipped).toContain("1 not needed");
    expect(skipped).not.toContain("Timeline details will appear");
    const empty = renderToStaticMarkup(
      createElement(PortalTimeline, { tasks: [] }),
    );
    expect(empty).toContain("Timeline details will appear");
    expect(empty).not.toContain("<details");
    const client = renderToStaticMarkup(
      createElement(PortalTimeline, { tasks, client: true }),
    );
    expect(client).not.toContain("Attorney Review");
    expect(client).not.toContain("HOA Review");
    expect(client).not.toContain("Shared step note");
    expect(client).not.toContain("<details");
    expect(client).toContain("Home Inspections");
  });
  it("writes each supplied client contact's phone and email beneath its name while retaining Email buttons", () => {
    const people = [
      {
        id: "lender",
        name: "Jamie Lender",
        role: "lender",
        phone: "555-0101",
        email: "lender@example.test",
      },
      {
        id: "agent",
        name: "Taylor Agent",
        role: "my_agent",
        phone: "555-0102",
        email: "agent@example.test",
      },
      {
        id: "title",
        name: "Sam Title",
        role: "title_rep",
        phone: "555-0103",
        email: "title@example.test",
      },
    ];
    for (const client of [true, false]) {
      const html = renderToStaticMarkup(
        createElement(PortalPeople, { people, client }),
      );
      for (const person of people) {
        expect(html).toContain(`<strong>${person.name}</strong>`);
        expect(html).toContain(`<p>${person.phone}</p>`);
        expect(html).toContain(`>${person.email}</a>`);
        if (client) expect(html).toContain(`aria-label="Email ${person.name}"`);
      }
      expect(html).not.toContain("undefined");
    }
  });
});

describe("client timeline mockup behavior", () => {
  it.each(["pending", "completed"])(
    "excludes cash Clear to Close with status %s from client progress",
    (status) => {
      const source = [
        {
          id: "inspections",
          stepKey: "inspections",
          title: "Inspections",
          status: "completed",
          visibility: "client",
          dueDate: null,
          dueAt: null,
          dateRule: null,
          details: {},
        },
        {
          id: "clear_to_close",
          stepKey: "clear_to_close",
          title: "Clear to Close",
          status,
          visibility: "client",
          dueDate: null,
          dueAt: null,
          dateRule: null,
          details: {},
        },
        {
          id: "closing",
          stepKey: "closing",
          title: "Closing",
          status: "pending",
          visibility: "client",
          dueDate: null,
          dueAt: null,
          dateRule: null,
          details: {},
        },
      ];
      const render = (purchaseType: string) =>
        renderToStaticMarkup(
          createElement(ClientFile, {
            file: {
              id: "cash-progress",
              propertyAddress: "Synthetic Lane",
              stage: "under_contract",
              side: "buyer",
              tasks: canonicalPortalTimeline(source, "client", {
                side: "buyer",
                details: { purchaseType },
              }).map((task) => ({
                ...task,
                dueAt: task.dueAt?.toISOString() ?? null,
              })),
            },
          }),
        );
      const cash = render("cash");
      expect(cash).not.toContain("Clear to Close");
      expect(cash).toContain('aria-label="Timeline progress" value="1" max="2"');
      expect(cash).toContain("1 of 2 steps complete");
      const financed = render("financed");
      expect(financed).toContain("Clear to Close");
      expect(financed).toContain(
        `aria-label="Timeline progress" value="${status === "completed" ? 2 : 1}" max="3"`,
      );
    },
  );

  const render = (
    side: string,
    tasks: PortalFile["tasks"],
    stage = "under_contract",
  ) =>
    renderToStaticMarkup(
      createElement(ClientFile, {
        file: {
          id: "mockup",
          propertyAddress: "214 Synthetic Street",
          stage,
          side,
          tasks,
        },
      }),
    );
  const step = (
    stepKey: string,
    extra: Partial<NonNullable<PortalFile["tasks"]>[number]> = {},
  ) => ({
    id: stepKey,
    stepKey,
    title: stepKey,
    status: "pending",
    dueDate: "2026-08-25",
    ...extra,
  });
  it("uses the earliest dated open step and excludes hidden rows from progress", () => {
    const html = render("buyer", [
      step("preapproval_pof", { status: "completed", title: "Pre-Approval" }),
      step("loan_application", { dueDate: null }),
      step("earnest_money_due", { dueDate: "2026-08-01" }),
      step("home_warranty_ordered"),
      step("attorney_review", { status: "not_applicable" }),
    ]);
    expect(html).toContain("1 of 3 steps complete");
    expect(html).toMatch(/What’s next<\/p><h2>Earnest Money Due<\/h2>/);
    expect(html.match(/Up next/g)).toHaveLength(1);
    expect(html).not.toContain("Home Warranty");
    expect(html).not.toContain("Attorney Review");
    expect(html).toMatch(/<h3>Pre-Approval<\/h3><p>Done<\/p>/);
  });
  it.each(["buyer", "seller"])(
    "separates date/appointment lines on %s and removes them on completion",
    (side) => {
      for (const key of ["inspections", "final_walkthrough", "closing"]) {
        const task = step(key, {
          dateLabel: "Within 3 days before closing",
          scheduled: true,
          appointmentAt: "2026-09-19T15:12:00Z",
          appointmentPlace: "Sample Office",
        });
        const html = render(side, [task]);
        expect(html).toMatch(
          /<p>Within 3 days before closing<\/p><p class="bookedAppointment">Scheduled for Sat, Sep 19 at 11:12 AM · Sample Office<\/p>/,
        );
        expect(html).not.toContain("By Within");
        const done = render(side, [{ ...task, status: "completed" }]);
        expect(done).toContain("tickDone");
        expect(done).toContain("<p>Done</p>");
        expect(done).not.toContain("Scheduled for");
        expect(done).not.toContain("Up next");
        expect(done).not.toContain("What’s next");
        expect(done).toContain("1 of 1 steps complete");
      }
    },
  );
  it.each(["buyer", "seller"])(
    "shows updates instead of dates for open appraisal and clear-to-close steps on %s",
    (side) => {
      for (const key of ["appraisal_ordered", "appraisal", "clear_to_close"]) {
        const html = render(side, [
          step(key, {
            dateLabel: "Received",
            appointmentAt: "2026-09-08T15:00:00Z",
          }),
        ]);
        expect(html).toContain("Update to come");
        expect(
          html.slice(html.indexOf('aria-label="Your timeline"')),
        ).not.toContain("Received");
        expect(html).not.toContain("Scheduled for");
      }
    },
  );
  it("retains only the seller Appraisal Ordered appointment after checkoff", () => {
    const task = step("appraisal_ordered", {
      status: "completed",
      dateLabel: "By 8/25/26",
      scheduled: true,
    });
    const waiting = render("seller", [task]);
    expect(waiting).toMatch(
      /<h3>Appraisal Ordered<\/h3><p>Done<\/p><p>Scheduled details to come<\/p>/,
    );
    expect(waiting).not.toContain("By 8/25/26");
    const booked = render("seller", [
      { ...task, appointmentAt: "2026-09-08T15:00:00Z" },
    ]);
    expect(booked).toMatch(
      /<p>Done<\/p><p class="bookedAppointment">Scheduled for Tue, Sep 8 at 11:00 AM<\/p>/,
    );
    const buyer = render("buyer", [
      { ...task, appointmentAt: "2026-09-08T15:00:00Z" },
    ]);
    expect(buyer).toContain("<p>Done</p>");
    expect(buyer).not.toContain("Scheduled for");
  });
  it("retains the timeline for closed files with no Up next marker", () => {
    const html = render(
      "seller",
      [step("closing", { status: "completed" }), step("possession")],
      "closed",
    );
    expect(html).toContain("Your timeline");
    expect(html).toContain("<p>Done</p>");
    expect(html).not.toContain("Up next");
    expect(html).not.toContain("What’s next");
  });
  it("marks every earliest-date tie and lists each once in What's next, advancing after completion", () => {
    const tasks = [
      step("loan_application", { dueDate: "2026-12-07" }),
      step("inspections", { dueDate: "2026-12-01" }),
      step("remedies", { dueDate: "2026-12-01", dateLabel: "Received" }),
      step("title_commitment", { dueDate: "2026-12-01" }),
      step("appraisal", { dueDate: null }),
    ];
    const html = render("buyer", tasks);
    expect(html.match(/>Up next</g)).toHaveLength(3);
    const summary = html
      .split('aria-label="What’s next"')[1]
      .split("</section>")[0];
    expect(summary).toContain("<strong>Home Inspections</strong> · By 12/1/26");
    expect(summary).toContain("<strong>Remedies</strong> · Received");
    expect(summary).toContain("<strong>Title Commitment</strong> · By 12/1/26");
    expect(summary.match(/<li>/g)).toHaveLength(3);
    const advanced = render(
      "buyer",
      tasks.map((task) => ({
        ...task,
        status: task.dueDate === "2026-12-01" ? "completed" : "pending",
      })),
    );
    expect(advanced.match(/>Up next</g)).toHaveLength(1);
    expect(advanced).toMatch(
      /What’s next<\/p><h2>Loan Application<\/h2><p>By 12\/7\/26/,
    );
    expect(
      render("buyer", [step("appraisal", { dueDate: null })]),
    ).toContain("Up next");
  });
});

describe("agent timeline mockup behavior", () => {
  const Timeline = loadView(
    "apps/web/app/(portal)/portal/_views/PortalTimeline.tsx",
  )
    .PortalTimeline as typeof import("../../apps/web/app/(portal)/portal/_views/PortalTimeline").PortalTimeline;
  const Notice = loadView(
    "apps/web/app/(portal)/portal/_views/AppointmentConfirmations.tsx",
  ).AppointmentConfirmations as ComponentType<{
    email?: string;
    business?: string;
    packageCode?: string;
    hasCompliance?: boolean;
  }>;
  const step = (
    stepKey: string,
    extra: Partial<NonNullable<PortalFile["tasks"]>[number]> = {},
  ) => ({
    id: stepKey,
    stepKey,
    title: stepKey,
    status: "pending",
    dueDate: "2026-08-25",
    dateLabel: "By 8/25/26",
    ...extra,
  });
  const render = (tasks: NonNullable<PortalFile["tasks"]>) =>
    renderToStaticMarkup(createElement(Timeline, { tasks }));
  it("pins Pre-Approval first and keeps visible HOA steps adjacent without grouping a skipped row", () => {
    const tasks = [
      step("preapproval_pof", {
        title: "Proof of Funds",
        dueDate: null,
        dateLabel: "Received",
        status: "completed",
      }),
      step("condo_hoa_docs_provided", {
        title: "HOA Provision",
        dueDate: "2026-12-07",
      }),
      step("inspections", { title: "Inspections", dueDate: "2026-12-04" }),
      step("condo_hoa_doc_review", {
        title: "HOA Review",
        dueDate: "2026-12-01",
      }),
    ];
    const html = render(tasks);
    expect(html.indexOf("<h3>Proof of Funds</h3>")).toBeLessThan(
      html.indexOf("<h3>HOA Provision</h3>"),
    );
    expect(html.indexOf("<h3>HOA Provision</h3>")).toBeLessThan(
      html.indexOf("<h3>HOA Review</h3>"),
    );
    expect(html.indexOf("<h3>HOA Review</h3>")).toBeLessThan(
      html.indexOf("<h3>Inspections</h3>"),
    );
    expect(html).toContain("<h3>Proof of Funds</h3><p>Received</p>");
    const skipped = render(
      tasks.map((task) =>
        task.stepKey === "condo_hoa_doc_review"
          ? { ...task, status: "not_applicable" }
          : task,
      ),
    );
    const [visible, folded] = skipped.split('<details class="notNeeded">');
    expect(visible.indexOf("<h3>Inspections</h3>")).toBeLessThan(
      visible.indexOf("<h3>HOA Provision</h3>"),
    );
    expect(visible).not.toContain("HOA Review");
    expect(folded).toContain("HOA Review");
  });
  it("keeps both HOA steps, warranty and Title, and folds only not-needed rows without edit controls", () => {
    const html = render([
      step("home_warranty_ordered", { title: "Home Warranty Ordered" }),
      step("title_commitment", { title: "Title Commitment" }),
      step("condo_hoa_docs_provided", {
        title: "Condo / HOA Document Provision",
      }),
      step("condo_hoa_doc_review", { title: "Condo / HOA Document Review" }),
      step("attorney_review", {
        title: "Attorney Review",
        status: "not_applicable",
      }),
    ]);
    const [active, folded] = html.split('<details class="notNeeded">');
    for (const title of [
      "Home Warranty Ordered",
      "Title Commitment",
      "Condo / HOA Document Provision",
      "Condo / HOA Document Review",
    ])
      expect(active).toContain(title);
    expect(active).not.toContain("Attorney Review");
    expect(folded).toContain("1 not needed");
    expect(folded).toContain("Attorney Review");
    expect(html).not.toMatch(/<button|<input/);
  });
  it.each(["inspections", "final_walkthrough", "closing"])(
    "retains the date wording after completion for %s",
    (key) => {
      const task = step(key, {
        title: "Step",
        dateLabel: "Within 3 days before closing",
        appointmentAt: "2026-11-17T14:30:00Z",
        appointmentPlace: "Sample Title Office",
      });
      expect(render([task])).toMatch(
        /<p>Within 3 days before closing<\/p><p class="bookedAppointment">Scheduled for Tue, Nov 17 at 9:30 AM · Sample Title Office<\/p>/,
      );
      const done = render([{ ...task, status: "completed" }]);
      expect(done).toMatch(
        /<h3>Step<\/h3><p>Within 3 days before closing<\/p>/,
      );
      expect(done).not.toContain("<p>Done</p>");
      expect(done).toContain("tickDone");
      expect(done).not.toContain("timelineStatus");
      expect(done).not.toContain("Scheduled for");
      expect(render([{ ...task, appointmentAt: null }])).toContain(
        "Scheduled details to come",
      );
    },
  );
  it.each(["appraisal_ordered", "appraisal", "clear_to_close"])(
    "shows update wording on open %s and its saved date wording on completion",
    (key) => {
      const task = step(key, { title: "Step", dateLabel: "Received" });
      expect(render([task])).toContain("Update to come");
      expect(render([task])).not.toContain("Received");
      expect(render([{ ...task, status: "completed" }])).toMatch(
        /<h3>Step<\/h3><p>Received<\/p>/,
      );
    },
  );
  it("shows an Appraisal Ordered booking only after completion, with no placeholder when unbooked", () => {
    const task = step("appraisal_ordered", {
      title: "Appraisal Ordered",
      status: "completed",
    });
    const empty = render([task]);
    expect(empty).toContain("<p>By 8/25/26</p>");
    expect(empty).not.toContain("<p>Done</p>");
    expect(empty).not.toContain("Scheduled details to come");
    const booked = { ...task, appointmentAt: "2026-09-08T15:00:00Z" };
    expect(render([booked])).toMatch(
      /<p>By 8\/25\/26<\/p><p class="bookedAppointment">Scheduled for Tue, Sep 8 at 11:00 AM<\/p>/,
    );
    expect(render([{ ...booked, status: "pending" }])).not.toContain(
      "Scheduled for",
    );
  });
  it("retains completed real dates, exact text and money details without adding agent next markers", () => {
    const html = render([
      step("earnest_money_due", {
        title: "Earnest Money Due",
        status: "completed",
        moneyLine: "$1,000 to Valmer Land Title",
      }),
      step("home_warranty_ordered", {
        title: "Home Warranty Ordered",
        moneyLine: "$569 with HSP",
      }),
      step("condo_hoa_docs_provided", {
        title: "Condo / HOA Document Provision",
        status: "completed",
        dateLabel: "Provided to the buyers 11/25",
      }),
    ]);
    expect(html).toContain(
      "<h3>Earnest Money Due</h3><p>By 8/25/26</p><p>$1,000 to Valmer Land Title</p>",
    );
    expect(html).toContain("<p>$569 with HSP</p>");
    expect(html).toContain("<p>Provided to the buyers 11/25</p>");
    expect(html).not.toContain("<p>Done</p>");
    expect(html).not.toMatch(/Up next|<progress/);
    expect(
      render([
        step("earnest_money_due", {
          dueDate: null,
          dateLabel: undefined,
          status: "completed",
        }),
      ]),
    ).not.toMatch(/<p>|undefined/);
  });
  it("removes the HTO note and always uses the Weatherly compliance note with collapsed loop instructions", () => {
    const notice = (business: string, packageCode: string) =>
      renderToStaticMarkup(
        createElement(Notice, { business, packageCode, hasCompliance: true }),
      );
    const hto = notice("hto", "complete");
    expect(hto).toContain('href="mailto:ireland@weatherlytc.com"');
    expect(hto).not.toContain("hometeamohio");
    const complete = notice("weatherly", "complete");
    expect(complete).toContain("open the loop and click Submit for Review.");
    expect(complete).toContain("<details");
    expect(complete).not.toMatch(/<details[^>]*\sopen/);
    expect(complete).toContain("How to add me to your loop");
    expect(complete).toContain("Transaction Coordinator");
    const essentials = notice("weatherly", "essentials");
    expect(essentials).toContain("Weatherly TC · Contract to Close + Compliance");
    expect(essentials).toContain("<details");
    expect(essentials).toContain("click Submit for Review");
  });
  it("keeps exact date text, uses the business-specific email in the permanent note", () => {
    const html = render([
      step("remedies", { title: "Remedies", dateLabel: "Received" }),
    ]);
    expect(html).toContain("<p>Received</p>");
    expect(html).not.toContain("By Received");
    const note = renderToStaticMarkup(
      createElement(Notice, { email: "custom.tc@example.test" }),
    );
    expect(note).toContain("<strong>Keep me in the loop:</strong>");
    expect(note).toContain('href="mailto:ireland@weatherlytc.com"');
    expect(note).toContain(
      "keep everyone informed throughout the transaction.",
    );
    expect(note).not.toMatch(/<button|dismiss/);
    const unsafe = renderToStaticMarkup(
      createElement(Notice, {
        email: "test@example.test?bcc=other@example.test",
      }),
    );
    expect(unsafe).toContain('href="mailto:ireland@weatherlytc.com"');
    expect(unsafe).not.toContain("bcc=");
  });
});


describe("agent file card next-step presentation", () => {
  const FileCard = loadView("apps/web/app/(portal)/portal/_views/AgentWorkspace.tsx").FileCard as ComponentType<{file: PortalFile}>;
  const file = {id: "next-preview", title: "Preview Lane", stage: "under_contract", side: "seller", tasks: [{id: "appraisal", stepKey: "appraisal", title: "Appraisal Completed", status: "pending"}, {id: "closing", stepKey: "closing", title: "Closing", status: "pending", dueDate: "2026-12-30"}]} as PortalFile;
  const renderCard = (data = file) => renderToStaticMarkup(createElement(FileCard, {file: data}));
  it("shows status alone, side, and undated fallback wording", () => {
    const html = renderCard();
    expect(html).toContain("Under contract</span>");
    expect(html).not.toContain("File created");
    expect(html).toContain("Seller side");
    expect(html).toContain("Next: Appraisal Completed · Update to come");
    expect(html).not.toContain("Next: Closing");
  });
  it.each(["closed", "archived", "terminated"])("hides Next for %s files", stage => {
    expect(renderCard({...file, stage})).not.toContain("Next:");
  });
  it("preserves intake receipt copy and uses the intake side", () => {
    const html = renderCard({...file, stage: "pending_review", side: "buyer"});
    expect(html).toContain("New contract · Intake received");
    expect(html).toContain("Buyer side");
    expect(html).toContain("Ireland is reviewing your intake. The timeline appears once she creates the file.");
    expect(html).not.toContain("Next:");
  });
});

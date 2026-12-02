import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { providerResponseSchema } from "../src/response-schema";
import { generateStructured } from "../src/gateway";
import { creationProposalSchema } from "../src/creation-extraction/proposal";
import {
  creationResponseSchema,
  decodeCreationResponse,
} from "../src/creation-extraction/response";

afterEach(() => vi.unstubAllEnvs());
function configure() {
  vi.stubEnv("OPENROUTER_API_KEY", "synthetic-key");
  vi.stubEnv("OPENROUTER_MODEL", "anthropic/claude-sonnet-4.6");
  vi.stubEnv("OPENROUTER_APPROVED_PROVIDERS", "amazon-bedrock/us");
  vi.stubEnv("OPENROUTER_ZDR_APPROVED", "true");
  vi.stubEnv("OPENROUTER_ACCOUNT_PRIVACY_VERIFIED", "true");
}
function checkGrammar(schema: any) {
  if (typeof schema !== "object" || schema === null) return;
  for (const keyword of [
    "oneOf",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "pattern",
    "maxItems",
    "uniqueItems",
    "additionalItems",
  ])
    expect(schema).not.toHaveProperty(keyword);
  if (schema.minItems !== undefined) expect([0, 1]).toContain(schema.minItems);
  expect(Array.isArray(schema.items)).toBe(false);
  if (schema.type === "object") expect(schema.additionalProperties).toBe(false);
  for (const child of Object.values(schema.properties ?? {}))
    checkGrammar(child);
  for (const child of Object.values(schema.definitions ?? {}))
    checkGrammar(child);
  for (const child of schema.anyOf ?? []) checkGrammar(child);
  if (schema.items) checkGrammar(schema.items);
}
const emptyProposal = {
  propertyAddress: null,
  purchasePriceCents: null,
  acceptance: null,
  buyers: [],
  sellers: [],
  earnestMoneyCents: null,
  earnestMoneyHolder: null,
  homeWarrantyCompany: null,
  homeWarrantyCents: null,
  titleCompany: null,
  dates: [],
};
const emptyResponse = { facts: [], dates: [] };
describe("approved provider response grammar", () => {
  it("adapts the actual extraction schema, including nested date-rule unions and tuples, without changing the application schema", () => {
    const original = z.toJSONSchema(creationProposalSchema, {
      target: "draft-07",
    });
    const wire = providerResponseSchema(creationResponseSchema);
    checkGrammar(wire);
    expect(JSON.stringify(original)).toContain('"oneOf"');
    expect(
      z.toJSONSchema(creationProposalSchema, { target: "draft-07" }),
    ).toEqual(original);
    expect(wire.required).toEqual(["facts", "dates"]);
    expect(wire.properties?.facts).toBeDefined();
    expect(JSON.stringify(wire)).toContain("Application validation requires:");
    expect(JSON.stringify(wire)).toContain("maxItems=2");
    expect(JSON.stringify(wire)).not.toContain('"anyOf"');
    expect(wire.definitions).toBeDefined();
  });
  it("keeps schema keyword names when they are literal property names", () => {
    const wire = providerResponseSchema(
      z
        .object({
          oneOf: z.string().min(1),
          minimum: z.number().min(0),
        })
        .strict(),
    );
    expect(wire.properties).toHaveProperty("oneOf");
    expect(wire.properties).toHaveProperty("minimum");
    expect(wire.required).toEqual(["oneOf", "minimum"]);
    expect(wire.properties?.oneOf).toMatchObject({ type: "string" });
    checkGrammar(wire);
  });
  it("sends the compatible creation grammar through the real gateway while retaining strict output and the approved privacy route", async () => {
    configure();
    const fetcher = vi.fn(async (_url: unknown, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body));
      checkGrammar(body.response_format.json_schema.schema);
      expect(body.response_format.json_schema.strict).toBe(true);
      expect(body.provider.only).toEqual(["amazon-bedrock/us"]);
      expect(body.provider).toMatchObject({
        zdr: true,
        data_collection: "deny",
        allow_fallbacks: false,
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(emptyResponse) } }],
        }),
      );
    });
    const result = await generateStructured(
      {
        purpose: "document_extraction",
        instructions: "Synthetic only",
        data: {},
        schema: creationResponseSchema,
      },
      fetcher,
    );
    expect(decodeCreationResponse(result.data)).toEqual(emptyProposal);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  const constraints = z
    .object({
      amount: z.number().int().min(0).max(5),
      code: z
        .string()
        .min(2)
        .max(4)
        .regex(/^[A-Z]+$/),
      pair: z.tuple([z.literal("first"), z.literal("second")]),
      kind: z.discriminatedUnion("type", [
        z.object({ type: z.literal("fixed"), day: z.string() }).strict(),
        z
          .object({ type: z.literal("relative"), offset: z.number().min(0) })
          .strict(),
      ]),
    })
    .strict();
  const valid = {
    amount: 2,
    code: "OK",
    pair: ["first", "second"],
    kind: { type: "fixed", day: "2026-12-02" },
  };
  it.each([
    { ...valid, amount: -1 },
    { ...valid, amount: 6 },
    { ...valid, code: "X" },
    { ...valid, code: "TOOLONG" },
    { ...valid, code: "no" },
    { ...valid, pair: ["first"] },
    { ...valid, pair: ["second", "first"] },
    { ...valid, kind: { type: "unknown" } },
    { ...valid, surprise: true },
  ])(
    "still rejects an output that violates application constraints: %j",
    async (output) => {
      configure();
      checkGrammar(providerResponseSchema(constraints));
      await expect(
        generateStructured(
          {
            purpose: "document_extraction",
            instructions: "",
            data: {},
            schema: constraints,
          },
          async () =>
            new Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify(output) } }],
              }),
            ),
        ),
      ).rejects.toMatchObject({ code: "AI_INVALID_RESULT" });
    },
  );
});

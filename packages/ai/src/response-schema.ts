import { z } from "zod";

// Claude/Bedrock accepts a JSON Schema subset. Keep the complete Zod schema
// for validation in gateway.ts; this adapts only the grammar sent to the model.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs
export function providerResponseSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    target: "draft-07",
    reused: "ref",
    override: ({ jsonSchema }) => {
      if (jsonSchema.oneOf) {
        jsonSchema.anyOf = jsonSchema.oneOf;
        delete jsonSchema.oneOf;
      }
      // Tuple grammars are unsupported too. Preserve their element alternatives;
      // the original tuple validator still enforces positions and exact length.
      if (Array.isArray(jsonSchema.items)) {
        const items = [
          ...new Map(
            jsonSchema.items.map((item) => [JSON.stringify(item), item]),
          ).values(),
        ].map((item) => {
          if (typeof item === "boolean")
            throw new Error(
              "Boolean tuple schemas are unsupported by the AI provider.",
            );
          return item;
        });
        jsonSchema.items = items.length === 1 ? items[0] : { anyOf: items };
        delete jsonSchema.additionalItems;
      }
      const constraints: string[] = [];
      for (const key of [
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
      ] as const) {
        if (jsonSchema[key] !== undefined) {
          constraints.push(`${key}=${JSON.stringify(jsonSchema[key])}`);
          delete jsonSchema[key];
        }
      }
      if (jsonSchema.minItems !== undefined && jsonSchema.minItems > 1) {
        constraints.push(`minItems=${jsonSchema.minItems}`);
        delete jsonSchema.minItems;
      }
      if (constraints.length) {
        jsonSchema.description = [
          jsonSchema.description,
          `Application validation requires: ${constraints.join("; ")}.`,
        ]
          .filter(Boolean)
          .join(" ");
      }
    },
  });
}

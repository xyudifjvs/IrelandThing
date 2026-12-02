import { z } from "zod";
import { checklistDateRuleSchema } from "@weatherly/platform/handoff-contracts";
import { HttpError } from "@weatherly/platform";
import { creationProposalSchema } from "./proposal";

const dateShape = creationProposalSchema.shape.dates.element.shape;
const offset = checklistDateRuleSchema.options[1].shape.offset.shape;
const calendar = offset.calendar.unwrap().shape;
const factKeys = [
  "propertyAddress",
  "purchasePriceCents",
  "acceptance",
  "earnestMoneyCents",
  "earnestMoneyHolder",
  "homeWarrantyCompany",
  "homeWarrantyCents",
  "titleCompany",
  "buyer",
  "seller",
] as const;
// A compact, union-free wire format keeps the approved provider's compiled
// grammar bounded. The saved proposal and its complete validators are unchanged.
export const creationResponseSchema = z
  .object({
    facts: z
      .array(
        z
          .object({
            key: z.enum(factKeys),
            value: z.string().min(1).max(500),
            instant: z.string().max(100),
            evidence: dateShape.evidence,
          })
          .strict(),
      )
      .max(48),
    dates: z
      .array(
        z
          .object({
            key: dateShape.key,
            date: z.string().max(10),
            instant: z.string().max(100),
            rule: z
              .object({
                kind: z.enum(["none", "fixed", "relative", "earliest"]),
                offsets: z
                  .array(
                    z
                      .object({
                        anchorKind: z.enum(["acceptance", "step", "actual"]),
                        anchorKey: z.string().max(80),
                        amount: offset.amount,
                        unit: offset.unit,
                        counting: offset.counting,
                        rollover: offset.rollover,
                        workingWeekdays: z
                          .array(calendar.workingWeekdays.element)
                          .max(7),
                        excludedDates: calendar.excludedDates,
                      })
                      .strict(),
                  )
                  .max(2),
              })
              .strict(),
            evidence: dateShape.evidence,
          })
          .strict(),
      )
      .max(15),
  })
  .strict();

export function decodeCreationResponse(
  value: z.infer<typeof creationResponseSchema>,
) {
  try {
    const proposal: Record<string, unknown> = {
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
    };
    const seen = new Set<string>();
    for (const fact of value.facts) {
      if (fact.key !== "buyer" && fact.key !== "seller" && seen.has(fact.key))
        throw Error("Duplicate single-value fact");
      seen.add(fact.key);
      if (fact.key !== "acceptance" && fact.instant !== "")
        throw Error("Only acceptance facts may have an instant");
      let data: unknown = fact.value;
      if (fact.key.endsWith("Cents")) {
        if (!/^\d+$/.test(fact.value)) throw Error("Invalid cents");
        data = Number(fact.value);
      } else if (fact.key === "acceptance") {
        data = { date: fact.value, instant: fact.instant || null };
      }
      const supported = { value: data, evidence: fact.evidence };
      if (fact.key === "buyer" || fact.key === "seller") {
        (
          proposal[fact.key === "buyer" ? "buyers" : "sellers"] as unknown[]
        ).push(supported);
      } else proposal[fact.key] = supported;
    }
    proposal.dates = value.dates.map((item) => {
      const { kind, offsets } = item.rule;
      const expected = kind === "relative" ? 1 : kind === "earliest" ? 2 : 0;
      if (offsets.length !== expected) throw Error("Invalid rule offset count");
      const decoded = offsets.map(
        ({
          anchorKind,
          anchorKey,
          workingWeekdays,
          excludedDates,
          ...rest
        }) => {
          if (anchorKind === "acceptance" && anchorKey !== "")
            throw Error("Acceptance anchors must have no key");
          if (!workingWeekdays.length && excludedDates.length)
            throw Error("Excluded dates require a working calendar");
          return {
            ...rest,
            calendar: workingWeekdays.length
              ? { workingWeekdays, excludedDates }
              : null,
            anchor:
              anchorKind === "acceptance"
                ? { kind: "acceptance" as const }
                : { kind: anchorKind, key: anchorKey },
          };
        },
      );
      if (!item.date && item.instant) throw Error("An instant requires a date");
      const rule =
        kind === "none"
          ? null
          : kind === "fixed"
            ? { kind }
            : kind === "relative"
              ? { kind, offset: decoded[0] }
              : { kind, offsets: decoded };
      return {
        key: item.key,
        date: item.date
          ? { date: item.date, instant: item.instant || null }
          : null,
        rule,
        evidence: item.evidence,
      };
    });
    return creationProposalSchema.parse(proposal);
  } catch {
    throw new HttpError(
      502,
      "AI_INVALID_RESULT",
      "AI returned an invalid structured result.",
    );
  }
}
export const creationResponseInstructions =
  "Return facts and dates in the compact response schema. Omit unsupported facts entirely. Each fact has key, value as text, instant as empty text unless an exact acceptance instant is documented, and evidence. Use one buyer/seller fact per person; other fact keys may occur at most once. Amount values must be digits representing integer cents, with no currency symbol or separators. Acceptance value must be YYYY-MM-DD. Date entries use date YYYY-MM-DD or empty text when only a relative rule is supported, and instant as empty text when unstated. Each rule uses kind none or fixed with offsets [], relative with exactly one offset, or earliest with exactly two offsets. Each offset uses anchorKind acceptance with anchorKey empty, or step/actual with the existing checklist key. Empty workingWeekdays and excludedDates mean no specified calendar. Preserve signed units, counting and rollover policies. Never calculate a date from a relative rule.";

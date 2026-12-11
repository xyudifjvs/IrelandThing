import { defaultWeatherlyService } from "@weatherly/platform/handoff-contracts";

/** Only new/edited drafts and new receipts pass here. Accepted history is immutable. */
export function currentIntakeService(raw: unknown, business: string) {
  if (
    business !== "weatherly" ||
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  )
    return raw;
  const input = raw as Record<string, unknown>;
  // Preserve validation of invalid/retired selections rather than silently accepting them.
  if (
    input.packageCode !== undefined &&
    !["essentials", "complete"].includes(String(input.packageCode))
  )
    return raw;
  const reference = input.referenceIntake;
  let referenceIntake = reference;
  if (reference && typeof reference === "object" && !Array.isArray(reference)) {
    const r = reference as Record<string, unknown>;
    if (
      ["buyer", "seller", "buyer-compliance", "seller-compliance"].includes(
        String(r.variant),
      )
    )
      referenceIntake = {
        ...r,
        variant: String(r.variant).startsWith("seller")
          ? "seller-compliance"
          : "buyer-compliance",
        fields: {
          ...(r.fields &&
          typeof r.fields === "object" &&
          !Array.isArray(r.fields)
            ? r.fields
            : {}),
          service: "ctcc",
        },
      };
  }
  return {
    ...input,
    packageCode: defaultWeatherlyService,
    ...(reference ? { referenceIntake } : {}),
  };
}

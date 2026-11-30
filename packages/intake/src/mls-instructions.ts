/** Capture this intake's MLS answer only when its new transaction is created. */
export function intakeMlsInstructions(
  business: string,
  fields?: Record<string, string | boolean>,
) {
  if (business !== "weatherly" || fields?.mls !== "yes") return "";
  return [
    ["Selling agent", fields.mls_sell],
    ["Co-selling agent", fields.mls_cosell],
  ]
    .flatMap(([label, value]) =>
      typeof value === "string" && value.trim() ? [`${label}: ${value}`] : [],
    )
    .join("\n");
}

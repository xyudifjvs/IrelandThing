export type IntakeDraft = {
  id: string;
  revision: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  payload: Record<string, unknown>;
};
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
export function draftSummary(draft: IntakeDraft) {
  const ref = record(draft.payload.referenceIntake),
    f = record(ref.fields);
  const seller = String(ref.variant || draft.payload.side || "").startsWith(
      "seller",
    ),
    side = seller ? "Seller" : "Buyer";
  const street =
    [f.a_num, f.a_street].filter(Boolean).join(" ") ||
    String(draft.payload.propertyAddress || "").split(",")[0];
  const clients = Array.isArray(draft.payload.clients)
    ? draft.payload.clients
    : [];
  const name = String(f.b1_name || record(clients[0]).name || "")
    .trim()
    .split(/\s+/)
    .at(-1);
  const title =
    street ||
    (name ? `${name} · ${side} intake` : `New ${side.toLowerCase()} intake`);
  const step =
    typeof ref.step === "number" && Number.isInteger(ref.step)
      ? Math.max(0, Math.min(5, ref.step)) + 1
      : 1;
  return { title, side, step, unnamed: !street && !name };
}

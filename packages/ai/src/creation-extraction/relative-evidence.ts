import type { ChecklistDateRule } from "@weatherly/platform/handoff-contracts";
type Offset = Extract<ChecklistDateRule, { kind: "relative" }>["offset"];

const words =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
function spelled(number: number) {
  if (number < 20) return words[number];
  if (number > 99) return null;
  return (
    tens[Math.floor(number / 10) - 2] +
    (number % 10 ? "[ -]" + words[number % 10] : "")
  );
}

const anchors: Record<string, RegExp> = {
  acceptance:
    /\b(?:accept(?:ed|ance)|effective date|ratification|execution)\b/i,
  closing: /\b(?:clos(?:ing|e(?! of the inspection))|settlement|funding)\b/i,
  inspections: /\binspection(?:s)?\b/i,
  remedies: /\bremed(?:y|ies)\b/i,
  remedies_negotiated:
    /\b(?:agreement to remedy|remed(?:y|ies) (?:period|negotiation|agreement))\b/i,
  condo_hoa_docs_provided:
    /\b(?:deliver\w*|receipt|receiv\w*|provi\w*|documents?)\b/i,
  appraisal: /\bappraisal\b/i,
  loan_commitment: /\b(?:loan commitment|financing)\b/i,
  loan_application: /\bapplication\b/i,
  title_commitment: /\b(?:title|commitment)\b/i,
  earnest_money_due: /\b(?:deposit|earnest money)\b/i,
  possession: /\bpossession\b/i,
  attorney_review: /\battorney\b/i,
  final_walkthrough: /\b(?:verification|walk.?through)\b/i,
  preapproval_pof: /\b(?:qualification|pre.?approval|proof of funds)\b/i,
  condo_hoa_doc_review: /\breview\b/i,
};

// Text being on a page is insufficient for a calculation. Check the stated
// quantity, unit, direction and event before allowing a linked suggestion.
export function supportsOffset(quote: string, offset: Offset, key: string) {
  const { anchor, unit, amount, counting } = offset;
  const trigger = anchor.kind === "acceptance" ? "acceptance" : anchor.key;
  if (
    !Object.hasOwn(anchors, trigger) ||
    trigger === key ||
    (trigger === "acceptance" && anchor.kind !== "acceptance")
  )
    return false;
  const text = quote
    .replace(/\b(\d+)\s*\(not applicable if [^)]{1,140}\)/gi, "$1")
    .replace(/\(if left blank[^)]{0,160}\)/gi, " ");
  if (!anchors[trigger].test(text)) return false;
  if (
    anchor.kind === "actual" &&
    !/\b(?:deliver\w*|receipt|receiv\w*|actual\w*|complet\w*|provi\w*)\b/i.test(
      text,
    )
  )
    return false;
  if (
    key === "condo_hoa_doc_review" &&
    trigger === "condo_hoa_docs_provided" &&
    anchor.kind !== "actual" &&
    /\b(?:receipt|receiv|deliver)/i.test(text)
  )
    return false;
  if (!amount) {
    if (
      /\b(?:within|by the (?:end|expiration) of|no later than the (?:end|expiration) of) (?:the )?(?:specified )?inspection (?:\d{1,4} )?period\b/i.test(
        text,
      )
    )
      return trigger === "inspections";
    if (/\bat closing\b/i.test(text)) return trigger === "closing";
    const when = text.match(
      /\b(?:same day as|upon|by the (?:end|expiration) of|on (?:the )?(?:date|day) of|no later than the (?:end|expiration) of)\s+([^,.;]{1,65})/i,
    );
    return !!when && anchors[trigger].test(when[1]);
  }
  const number = Math.abs(amount);
  const word = spelled(number);
  const quantity = new RegExp(
    "(?<![\\d.,-])\\b(?:" +
      number +
      (word ? "|" + word : "") +
      ")\\b\\s*\\)?\\s*[- ]?\\s*(?:(calendar|business|working|banking)\\s+)?" +
      (unit === "days" ? "days?" : "(?:hours?|hrs?)") +
      "\\b",
    "gi",
  );
  for (const match of text.matchAll(quantity)) {
    const prefix = text
      .slice(0, match.index)
      .trimEnd()
      .split(" ")
      .pop()
      ?.toLowerCase();
    if (prefix && (tens.includes(prefix) || prefix === "hundred")) continue;
    const kind = match[1]?.toLowerCase();
    if (
      kind &&
      (kind === "calendar" ? counting === "business" : counting !== "business")
    )
      continue;
    const end = match.index + match[0].length;
    const after = text
      .slice(end, end + 175)
      .split(/[,;]?\s+or\s+\d+\s+(?:calendar |business )?(?:day|hour)/i)[0];
    const direction = after.match(
      /\b(before|prior to|preceding|after|following|from|subsequent to)\b/i,
    )?.[0];
    if (
      direction &&
      /^(before|prior to|preceding)$/i.test(direction) !== amount < 0
    )
      continue;
    if (
      amount < 0 &&
      !direction &&
      !/\b(?:before|prior to|preceding)\b/i.test(text)
    )
      continue;
    if (direction) {
      const event = after
        .slice(after.indexOf(direction) + direction.length)
        .split(/[.;]/)[0];
      if (
        /\b(?:acceptance|closing|receipt|inspection period|agreement to remedy)\b/i.test(
          event,
        ) &&
        !anchors[trigger].test(event)
      )
        continue;
    }
    return true;
  }
  return false;
}

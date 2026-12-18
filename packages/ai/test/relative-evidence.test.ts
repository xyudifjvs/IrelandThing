import { restoreLineNumbers } from "../src/creation-extraction/evidence";
import { expect, it } from "vitest";
import { supportsOffset } from "../src/creation-extraction/relative-evidence";
import { normalizeCreationProposal } from "../src/creation-extraction/proposal";
import { decodeCreationResponse } from "../src/creation-extraction/response";
const offset = {
  amount: 7,
  unit: "days",
  anchor: { kind: "acceptance" },
  counting: "calendar",
  rollover: "unspecified",
  calendar: null,
} as const;
const clause = "Inspections end 7 calendar days after acceptance";
it("rejects wrong amounts, units, triggers and direction even with a verbatim quote", () => {
  for (const change of [
    { amount: 8 },
    { amount: -7 },
    { unit: "hours" as const },
    {
      counting: "business" as const,
      calendar: { workingWeekdays: [1, 2, 3, 4, 5], excludedDates: [] },
    },
    { anchor: { kind: "step" as const, key: "closing" } },
  ])
    expect(
      supportsOffset(clause, { ...offset, ...change }, "inspections"),
    ).toBe(false);
  expect(supportsOffset(clause, offset, "inspections")).toBe(true);
  expect(
    supportsOffset(
      "within 17 days following acceptance",
      offset,
      "inspections",
    ),
  ).toBe(false);
  expect(
    supportsOffset(
      "within seven calendar days after acceptance",
      offset,
      "inspections",
    ),
  ).toBe(true);
  expect(
    supportsOffset(
      "within 7 (not applicable if the number of calendar 277 days is not inserted) calendar days after acceptance",
      offset,
      "inspections",
    ),
  ).toBe(true);
  expect(
    supportsOffset(
      "within 2 calendar days prior to the day of closing",
      { ...offset, amount: -2, anchor: { kind: "step", key: "closing" } },
      "final_walkthrough",
    ),
  ).toBe(true);
  expect(
    supportsOffset(
      "Requests within the Specified Inspection Period.",
      { ...offset, amount: 0, anchor: { kind: "step", key: "inspections" } },
      "remedies",
    ),
  ).toBe(true);
});
it("requires the receipt anchor for a deadline running from actual delivery", () => {
  const quote =
    "5 days after receipt of the last delivered documents or 10 days after acceptance, whichever shall first occur.";
  for (const kind of ["actual", "step"] as const)
    expect(
      supportsOffset(
        quote,
        {
          ...offset,
          amount: 5,
          anchor: { kind, key: "condo_hoa_docs_provided" },
        },
        "condo_hoa_doc_review",
      ),
    ).toBe(kind === "actual");
  expect(
    supportsOffset(quote, { ...offset, amount: 10 }, "condo_hoa_doc_review"),
  ).toBe(true);
});
it("withholds an invented eight-day offset and highlights delivery requirements", () => {
  const evidence = { page: 1, versionId: "v", quote: clause };
  const proposal = decodeCreationResponse({ facts: [], dates: [] });
  proposal.acceptance = {
    value: { date: "2027-04-12", instant: null },
    evidence: { ...evidence, quote: "Signed 04/12/2027" },
  };
  proposal.dates = [
    {
      key: "inspections",
      date: null,
      rule: { kind: "relative", offset: { ...offset, amount: 8 } },
      evidence,
    },
  ];
  const parsed = normalizeCreationProposal(proposal, {
    documents: [
      {
        versionId: "v",
        documentId: "d",
        pages: [
          {
            page: 1,
            text:
              clause +
              ". Signed 04/12/2027. Date of Acceptance means executed by all and delivered to the offering party.",
          },
        ],
      },
    ],
  });
  expect(parsed.acceptanceNeedsDelivery).toBe(true);
  expect(parsed.dates).toHaveLength(0);
});

it("requires actual receipt, the complete quantity and the correct same-day event", () => {
  expect(
    supportsOffset(
      "5 days after delivery of the HOA documents",
      {
        ...offset,
        anchor: { kind: "step", key: "condo_hoa_docs_provided" },
        amount: 5,
      },
      "condo_hoa_doc_review",
    ),
  ).toBe(false);
  expect(
    supportsOffset(
      "twenty seven calendar days after acceptance",
      offset,
      "inspections",
    ),
  ).toBe(false);
  expect(
    supportsOffset(
      "by the end of the inspection period, 7 days after acceptance",
      { ...offset, amount: 0 },
      "remedies",
    ),
  ).toBe(false);
  expect(
    supportsOffset(
      "within the specified inspection 123 period",
      { ...offset, amount: 0, anchor: { kind: "step", key: "inspections" } },
      "remedies",
    ),
  ).toBe(true);
});
it("recovers only exact spans interrupted by consecutive margin labels", () => {
  const text =
    "91 The buyer has 7 calendar days after\n92 acceptance for inspections.";
  expect(restoreLineNumbers(text, "7 calendar days after acceptance")).toBe(
    "7 calendar days after 92 acceptance",
  );
  expect(restoreLineNumbers(text, "8 calendar days after acceptance")).toBe(
    "8 calendar days after acceptance",
  );
  expect(
    restoreLineNumbers("Buyer has\n7 days after acceptance", "Buyer has days"),
  ).toBe("Buyer has days");
});

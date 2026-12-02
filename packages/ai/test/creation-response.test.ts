import { describe, expect, it } from "vitest";
import { creationProposalSchema } from "../src/creation-extraction/proposal";
import {
  creationResponseSchema,
  decodeCreationResponse,
} from "../src/creation-extraction/response";

const evidence = {
  versionId: "synthetic-version",
  page: 1,
  quote: "Synthetic signed term",
};
const offset = {
  anchorKind: "step",
  anchorKey: "closing",
  amount: -3,
  unit: "days",
  counting: "calendar",
  rollover: "none",
  workingWeekdays: [],
  excludedDates: [],
};
const date = {
  key: "final_walkthrough",
  date: "",
  instant: "",
  rule: { kind: "relative", offsets: [offset] },
  evidence,
};
const decode = (wire: unknown) =>
  decodeCreationResponse(creationResponseSchema.parse(wire));

describe("compact extraction response conversion", () => {
  it("restores every saved fact type, individual buyers/sellers, exact fixed dates and acceptance clocks", () => {
    const fields = {
      propertyAddress: "121 Synthetic Lane",
      purchasePriceCents: "32500000",
      acceptance: "2026-12-02",
      earnestMoneyCents: "100000",
      earnestMoneyHolder: "Synthetic Title",
      homeWarrantyCompany: "Synthetic Warranty",
      homeWarrantyCents: "56900",
      titleCompany: "Synthetic Title",
    };
    const facts = Object.entries(fields).map(([key, value]) => ({
      key,
      value,
      instant: key === "acceptance" ? "2026-12-02T12:00:00-05:00" : "",
      evidence,
    }));
    facts.push(
      { key: "buyer", value: "Avery Sample", instant: "", evidence },
      { key: "buyer", value: "Taylor Sample", instant: "", evidence },
      { key: "seller", value: "Casey Sample", instant: "", evidence },
    );
    const result = decode({
      facts,
      dates: [
        {
          ...date,
          key: "closing",
          date: "2026-12-21",
          rule: { kind: "fixed", offsets: [] },
        },
      ],
    });
    expect(result.propertyAddress?.value).toBe(fields.propertyAddress);
    expect(result.purchasePriceCents?.value).toBe(32500000);
    expect(result.earnestMoneyCents?.value).toBe(100000);
    expect(result.homeWarrantyCents?.value).toBe(56900);
    expect(result.earnestMoneyHolder?.value).toBe(fields.earnestMoneyHolder);
    expect(result.homeWarrantyCompany?.value).toBe(fields.homeWarrantyCompany);
    expect(result.titleCompany?.value).toBe(fields.titleCompany);
    expect(result.acceptance?.value).toEqual({
      date: "2026-12-02",
      instant: "2026-12-02T12:00:00-05:00",
    });
    expect(result.buyers.map((p) => p.value)).toEqual([
      "Avery Sample",
      "Taylor Sample",
    ]);
    expect(result.sellers.map((p) => p.value)).toEqual(["Casey Sample"]);
    expect(result.dates[0]).toMatchObject({
      date: { date: "2026-12-21", instant: null },
      rule: { kind: "fixed" },
      evidence,
    });
    expect(creationProposalSchema.parse(result)).toEqual(result);
  });
  it("keeps missing fields null and preserves signed relative/earliest rules, actual-event anchors, hours and calendars", () => {
    const second = {
      ...offset,
      anchorKind: "actual",
      anchorKey: "condo_hoa_docs_provided",
      amount: 48,
      unit: "hours",
      counting: "business",
      rollover: "next_workday",
      workingWeekdays: [1, 2, 3, 4, 5],
      excludedDates: ["2026-12-25"],
    };
    const result = decode({
      facts: [],
      dates: [
        date,
        {
          ...date,
          key: "condo_hoa_doc_review",
          rule: { kind: "earliest", offsets: [offset, second] },
        },
      ],
    });
    expect(result.purchasePriceCents).toBeNull();
    expect(result.buyers).toEqual([]);
    expect(result.dates[0].date).toBeNull();
    expect(result.dates[0].rule).toEqual({
      kind: "relative",
      offset: {
        anchor: { kind: "step", key: "closing" },
        amount: -3,
        unit: "days",
        counting: "calendar",
        rollover: "none",
        calendar: null,
      },
    });
    expect(result.dates[1].rule).toMatchObject({
      kind: "earliest",
      offsets: [
        result.dates[0].rule?.kind === "relative"
          ? result.dates[0].rule.offset
          : {},
        {
          anchor: { kind: "actual", key: "condo_hoa_docs_provided" },
          amount: 48,
          unit: "hours",
          calendar: {
            workingWeekdays: [1, 2, 3, 4, 5],
            excludedDates: ["2026-12-25"],
          },
        },
      ],
    });
  });
  it("restores acceptance anchors without inventing a date or a rule", () => {
    const result = decode({
      facts: [],
      dates: [
        {
          ...date,
          rule: {
            kind: "relative",
            offsets: [{ ...offset, anchorKind: "acceptance", anchorKey: "" }],
          },
        },
        {
          ...date,
          key: "closing",
          date: "2026-12-21",
          rule: { kind: "none", offsets: [] },
        },
      ],
    });
    expect(result.dates[0].rule).toMatchObject({
      kind: "relative",
      offset: { anchor: { kind: "acceptance" } },
    });
    expect(result.dates[1].rule).toBeNull();
  });
  it.each([
    {
      facts: [
        { key: "purchasePriceCents", value: "1.25", instant: "", evidence },
      ],
      dates: [],
    },
    {
      facts: [
        {
          key: "purchasePriceCents",
          value: "9007199254740992",
          instant: "",
          evidence,
        },
      ],
      dates: [],
    },
    {
      facts: [
        { key: "titleCompany", value: "A", instant: "", evidence },
        { key: "titleCompany", value: "B", instant: "", evidence },
      ],
      dates: [],
    },
    {
      facts: [
        {
          key: "buyer",
          value: "Avery",
          instant: "2026-12-02T12:00:00Z",
          evidence,
        },
      ],
      dates: [],
    },
    {
      facts: [],
      dates: [{ ...date, rule: { kind: "relative", offsets: [] } }],
    },
    {
      facts: [],
      dates: [{ ...date, rule: { kind: "fixed", offsets: [offset] } }],
    },
    {
      facts: [],
      dates: [{ ...date, rule: { kind: "earliest", offsets: [offset] } }],
    },
    {
      facts: [],
      dates: [
        {
          ...date,
          rule: {
            kind: "relative",
            offsets: [
              { ...offset, anchorKind: "acceptance", anchorKey: "closing" },
            ],
          },
        },
      ],
    },
    {
      facts: [],
      dates: [
        {
          ...date,
          rule: { kind: "relative", offsets: [{ ...offset, amount: 3651 }] },
        },
      ],
    },
    {
      facts: [],
      dates: [
        {
          ...date,
          rule: {
            kind: "relative",
            offsets: [{ ...offset, counting: "business" }],
          },
        },
      ],
    },
    {
      facts: [],
      dates: [
        {
          ...date,
          rule: {
            kind: "relative",
            offsets: [{ ...offset, workingWeekdays: [1, 1] }],
          },
        },
      ],
    },
    { facts: [], dates: [{ ...date, date: "2026-02-30" }] },
    { facts: [], dates: [date, date] },
    { facts: [], dates: [{ ...date, instant: "2026-12-02T12:00:00Z" }] },
  ])(
    "rejects invalid transport values with the retryable structured-result error: %j",
    (wire) => {
      expect(() => decode(wire)).toThrow(
        expect.objectContaining({ code: "AI_INVALID_RESULT" }),
      );
    },
  );
});

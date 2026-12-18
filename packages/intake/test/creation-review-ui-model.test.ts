import { expect, it } from "vitest";
import type { CreationProposal } from "../../ai/src/creation-extraction/proposal";
import {
  assembleDates,
  previewDates,
  suggestFacts,
  suggestPeople,
} from "../../../apps/web/app/(workspace)/workspace/_features/creation/review-model";

const evidence = {
  versionId: "signed-v1",
  page: 1,
  quote: "Title commitment December 4, 2026",
};

function proposal(): CreationProposal {
  return {
    propertyAddress: null,
    purchasePriceCents: null,
    acceptance: null,
    buyers: [],
    sellers: [{ value: "Name in contract", evidence }],
    earnestMoneyCents: null,
    earnestMoneyHolder: null,
    homeWarrantyCompany: null,
    homeWarrantyCents: null,
    titleCompany: null,
    dates: [
      {
        key: "title_commitment",
        date: { date: "2026-12-04", instant: null },
        rule: { kind: "fixed" },
        evidence,
      },
    ],
  };
}

it("leaves absent terms unresolved and keeps explicit manual edits ahead of signed suggestions", () => {
  const facts = { side: "seller" as const };
  const closing = {
    key: "closing",
    value: { date: "2026-12-15", instant: null },
    rule: { kind: "fixed" as const },
  };
  const inspection = {
    ...closing,
    key: "inspections",
    value: { date: "2026-11-20", instant: null },
  };
  const dates = [closing, inspection];
  const missing = previewDates(facts, assembleDates(facts, dates, null));
  expect(missing.get("title_commitment")).toBeNull();
  expect(missing.get("remedies")).toBeNull();
  const signedDates = assembleDates(facts, dates, proposal());
  expect(previewDates(facts, signedDates).get("title_commitment")?.date).toBe(
    "2026-12-04",
  );
  const cleared = assembleDates(
    facts,
    [closing, { key: "title_commitment", value: null, rule: null }],
    proposal(),
  );
  expect(previewDates(facts, cleared).get("title_commitment")).toBeNull();
});

it("keeps intake client details ahead of names in the extraction proposal", () => {
  const people = [
    {
      role: "client",
      name: "Submitted client",
      email: "agent-supplied@example.test",
      phone: "",
    },
  ];
  expect(suggestPeople(people, "seller", proposal())).toEqual(people);
  expect(suggestPeople([], "seller", proposal())).toEqual([
    { role: "client", name: "Name in contract", email: "", phone: "" },
  ]);
});

const offset = {
  anchor: { kind: "acceptance" as const },
  amount: 3,
  unit: "days" as const,
  counting: "unspecified" as const,
  rollover: "unspecified" as const,
  calendar: null,
};

it.each(["buyer", "seller"] as const)(
  "calculates linked %s deadlines and responds to edits without replacing a real event with its due date",
  (side) => {
    const signed = proposal();
    signed.acceptance = {
      value: { date: "2027-04-01", instant: null },
      evidence,
    };
    signed.dates = [
      {
        key: "remedies",
        date: null,
        rule: {
          kind: "relative",
          offset: {
            ...offset,
            amount: 1,
            anchor: { kind: "step", key: "inspections" },
          },
        },
        evidence,
      },
      {
        key: "inspections",
        date: null,
        rule: { kind: "relative", offset },
        evidence,
      },
      {
        key: "condo_hoa_docs_provided",
        date: null,
        rule: { kind: "relative", offset },
        evidence,
      },
      {
        key: "condo_hoa_doc_review",
        date: null,
        rule: {
          kind: "relative",
          offset: {
            ...offset,
            anchor: { kind: "actual", key: "condo_hoa_docs_provided" },
          },
        },
        evidence,
      },
      {
        key: "final_walkthrough",
        date: null,
        rule: {
          kind: "relative",
          offset: {
            ...offset,
            anchor: { kind: "step", key: "closing" },
            amount: -2,
            counting: "calendar",
          },
        },
        evidence,
      },
      {
        key: "closing",
        date: { date: "2027-04-23", instant: null },
        rule: { kind: "fixed" },
        evidence,
      },
    ];
    const facts = suggestFacts({ side }, signed);
    const dates = assembleDates(facts, [], signed);
    const initial = previewDates(facts, dates);
    expect(initial.get("inspections")?.date).toBe("2027-04-04"); // Sunday
    expect(initial.get("remedies")?.date).toBe("2027-04-05");
    expect(initial.get("condo_hoa_docs_provided")?.date).toBe("2027-04-04");
    expect(initial.get("condo_hoa_doc_review")).toBeNull();
    expect(initial.get("final_walkthrough")?.date).toBe("2027-04-21");
    const edits = assembleDates(
      facts,
      [
        {
          key: "closing",
          value: { date: "2027-04-29", instant: null },
          rule: { kind: "fixed" },
        },
      ],
      signed,
    );
    const amended = previewDates(
      { ...facts, acceptance: { date: "2027-04-04", instant: null } },
      edits,
    );
    expect(amended.get("final_walkthrough")?.date).toBe("2027-04-27");
    expect(amended.get("remedies")?.date).toBe("2027-04-08");
    expect(amended.get("condo_hoa_doc_review")).toBeNull();
    expect(
      previewDates({ ...facts, acceptance: null }, dates).get("remedies"),
    ).toBeNull();
  },
);

it("uses the acceptance cap until actual HOA receipt, even with earlier scheduled delivery", () => {
  const facts = { acceptance: { date: "2027-04-01", instant: null } };
  const preview = previewDates(facts, [
    {
      key: "condo_hoa_docs_provided",
      value: { date: "2027-04-02", instant: null },
      rule: { kind: "fixed" },
    },
    {
      key: "condo_hoa_doc_review",
      value: null,
      rule: {
        kind: "earliest",
        offsets: [
          {
            ...offset,
            anchor: { kind: "actual", key: "condo_hoa_docs_provided" },
          },
          { ...offset, amount: 10 },
        ],
      },
    },
  ]);
  expect(preview.get("condo_hoa_doc_review")?.date).toBe("2027-04-11");
});

it("calculates elapsed hours in the proposed timezone only from an exact start", () => {
  const facts = suggestFacts(
    { acceptance: { date: "2027-03-14", instant: "2027-03-14T06:30:00Z" } },
    null,
  );
  expect(facts.deadlineTimeZone).toBe("America/New_York");
  expect(
    suggestFacts({ deadlineTimeZone: "America/Chicago" }, null)
      .deadlineTimeZone,
  ).toBe("America/Chicago");
  const dates = [
    {
      key: "earnest_money_due",
      value: null,
      rule: {
        kind: "relative" as const,
        offset: { ...offset, amount: 2, unit: "hours" as const },
      },
    },
  ];
  expect(previewDates(facts, dates).get("earnest_money_due")?.instant).toBe(
    "2027-03-14T08:30:00.000Z",
  );
  expect(
    previewDates(
      { ...facts, acceptance: { date: "2027-03-14", instant: null } },
      dates,
    ).get("earnest_money_due"),
  ).toBeNull();
  expect(() =>
    previewDates({ ...facts, deadlineTimeZone: "Oops" }, dates),
  ).toThrow(/timezone/);
});

it("honors explicit calendars, holiday exclusions and rollover when choosing the earlier deadline", () => {
  const calendar = {
    workingWeekdays: [1, 2, 3, 4, 5],
    excludedDates: ["2027-04-05"],
  };
  const facts = { acceptance: { date: "2027-04-02", instant: null } }; // Friday
  const preview = previewDates(facts, [
    {
      key: "inspections",
      value: null,
      rule: {
        kind: "relative",
        offset: { ...offset, amount: 1, calendar, counting: "business" },
      },
    },
    {
      key: "remedies",
      value: null,
      rule: {
        kind: "earliest",
        offsets: [
          { ...offset, amount: 2, calendar, rollover: "next_workday" },
          { ...offset, amount: 6 },
        ],
      },
    },
  ]);
  expect(preview.get("inspections")?.date).toBe("2027-04-06");
  expect(preview.get("remedies")?.date).toBe("2027-04-06");
});

it("fills a single unmatched same-side name without dropping the partial intake details", () => {
  const partial = {
    role: "client",
    name: "",
    email: "original@example.test",
    phone: "555-0105",
  };
  expect(suggestPeople([partial], "seller", proposal())).toEqual([
    { ...partial, name: "Name in contract" },
  ]);
  const another = { ...partial, email: "different@example.test" };
  expect(suggestPeople([partial, another], "seller", proposal())).toEqual([
    partial,
    another,
  ]);
  const known = { ...partial, name: "Different named seller" };
  expect(suggestPeople([known, another], "seller", proposal())).toEqual([
    known,
    another,
  ]);
});

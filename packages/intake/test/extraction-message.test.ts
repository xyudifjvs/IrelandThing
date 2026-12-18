import { expect, it } from "vitest";
import { extractionMessage } from "../../../apps/web/app/(workspace)/workspace/_features/creation/extraction-message";
import { creationProposalSchema } from "../../ai/src/creation-extraction/proposal";
import { decodeCreationResponse } from "../../ai/src/creation-extraction/response";

const proposal = decodeCreationResponse({ facts: [], dates: [] });
const evidence = { versionId: "version", page: 1, quote: "Signed 01/01/2027" };
const value = { date: "2027-01-01", instant: null };
const message = (changes: object) =>
  extractionMessage({
    generation: 1,
    status: "proposed",
    proposal: creationProposalSchema.parse({ ...proposal, ...changes }),
  });

it("never reports an address or null proposal as date success", () => {
  expect(
    message({ propertyAddress: { value: "Synthetic", evidence } }),
  ).toContain("No dates were extracted");
  expect(
    extractionMessage({ generation: 1, status: "proposed", proposal: null }),
  ).toContain("No dates were extracted");
  expect(message({ acceptance: { value, evidence } })).toContain(
    "acceptance date only",
  );
});
it("reports actual deadline counts and missing anchors", () => {
  const date = { key: "inspections", date: value, rule: null, evidence };
  expect(message({ dates: [date] })).toBe(
    "Found 1 deadline for review. Acceptance date missing. Closing date missing.",
  );
  expect(
    message({
      dates: [date, { ...date, key: "closing" }],
      acceptance: { value, evidence },
    }),
  ).toBe("Found 2 deadlines for review. Acceptance date found.");
});

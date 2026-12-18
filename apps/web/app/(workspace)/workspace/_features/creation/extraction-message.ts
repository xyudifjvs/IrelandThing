import type { Review } from "./review-model";

export function extractionMessage({ status, proposal }: Review["extraction"]) {
  switch (status) {
    case "queued":
    case "running":
      return "Reading contract dates…";
    case "unavailable":
      return "Extraction is unavailable. Retry or enter the dates manually.";
    case "skipped":
      return "Extraction skipped.";
    case "idle":
      return "";
    case "proposed": {
      const count = proposal?.dates.length ?? 0;
      const acceptance = !!proposal?.acceptance;
      if (!count)
        return acceptance
          ? "Found the acceptance date only. No checklist deadlines were extracted. Retry or enter them manually."
          : "No dates were extracted. Check the selected documents, retry or enter dates manually.";
      const summary = count === 1 ? "1 deadline" : `${count} deadlines`;
      return `Found ${summary} for review. ${acceptance ? "Acceptance date found." : "Acceptance date missing."}${
        proposal?.dates.some(({ key }) => key === "closing")
          ? ""
          : " Closing date missing."
      }`;
    }
  }
}

import { HttpError } from "@weatherly/platform";
import { mondayOf } from "../../matters/src/private-notes/recurring";
export function validateGeneralFields(value: string) {
  const remaining = value.replace(/\{\{\s*week_of\s*\}\}/g, "");
  if (/\{\{|\}\}/.test(remaining))
    throw new HttpError(
      422,
      "GENERAL_FIELD_NOT_ALLOWED",
      "General emails can use only {{week_of}}. Transaction merge fields are unavailable.",
    );
}
export function fillGeneralFields(value: string, now = new Date()) {
  validateGeneralFields(value);
  const day = mondayOf(now);
  const [y, m, d] = day.split("-");
  return value.replace(
    /\{\{\s*week_of\s*\}\}/g,
    `${Number(m)}/${Number(d)}/${y.slice(2)}`,
  );
}

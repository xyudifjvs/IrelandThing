export type SignatureSettings = {
  signature: string;
  signatureFormat?: string;
  signatureMode?: string;
};
export function businessSignature(
  settings: SignatureSettings | null,
  _business?: string | null,
) {
  return {
    value: settings?.signature || "",
    format: settings?.signatureFormat || "plain",
    mode: settings?.signatureMode || "editor",
  };
}

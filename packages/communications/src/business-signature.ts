export type SignatureSettings = {
  signature: string;
  signatureFormat?: string;
  signatureMode?: string;
  htoSignature?: string;
  htoSignatureFormat?: string;
  htoSignatureMode?: string;
};
/** Only the file's stored business chooses its signature; missing means Weatherly. */
export function businessSignature(
  settings: SignatureSettings | null,
  business?: string | null,
) {
  if (business === "hto" && settings?.htoSignature !== undefined)
    return {
      value: settings.htoSignature,
      format: settings.htoSignatureFormat || "plain",
      mode: settings.htoSignatureMode || "editor",
    };
  return {
    value: settings?.signature || "",
    format: settings?.signatureFormat || "plain",
    mode: settings?.signatureMode || "editor",
  };
}

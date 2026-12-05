"use client";

import {
  expandSignatureBlocks,
  sanitizeSignatureHtml,
} from "../../../../../../../packages/communications/src/signature-html";
import { escapeEmailText } from "../../../../../../../packages/communications/src/email-body";

export function signaturePreviewDocument(html: string) {
  const content = sanitizeSignatureHtml(expandSignatureBlocks(html));
  return `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escapeEmailText("Signature preview")}</title></head><body style="margin:0;background:white;font-family:Arial,sans-serif"><div lang="en" dir="ltr">${content}</div></body></html>`;
}
export function SignaturePreview({
  html,
  title = "Signature preview",
}: {
  html: string;
  title?: string;
}) {
  return (
    <iframe
      title={title}
      sandbox=""
      srcDoc={signaturePreviewDocument(html)}
      style={{
        display: "block",
        width: "100%",
        height: 240,
        border: "1px solid #e6dfd4",
        background: "white",
      }}
    />
  );
}

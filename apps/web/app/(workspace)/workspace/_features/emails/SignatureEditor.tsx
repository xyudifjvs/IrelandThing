"use client";

import { useState } from "react";
import { editorEmailHtml } from "../../../../../../../packages/communications/src/email-body";
import {
  signatureBlock,
  expandSignatureBlocks,
} from "../../../../../../../packages/communications/src/signature-html";
import { RichEmailEditor } from "./RichEmailEditor";
import { SignaturePreview } from "./SignaturePreview";
import s from "../../_components/workspace.module.css";

export function SignatureEditor({
  name,
  label,
  defaultValue,
  format,
  mode,
  disabled,
}: {
  name: string;
  label: string;
  defaultValue: string;
  format?: string;
  mode?: string;
  disabled: boolean;
}) {
  const [html, setHtml] = useState(
    defaultValue ? editorEmailHtml(defaultValue, format) : "",
  );
  const [view, setView] = useState(mode === "html" ? "html" : "editor");
  return (
    <div className={s.field}>
      <span>{label}</span>
      <div role="group" aria-label={`${label} mode`} className={s.actions}>
        <button
          type="button"
          className={s.buttonSmall}
          aria-pressed={view === "editor"}
          disabled={disabled}
          onClick={() => setView("editor")}
        >
          Editor
        </button>
        <span aria-hidden="true">|</span>
        <button
          type="button"
          className={s.buttonSmall}
          aria-pressed={view === "html"}
          disabled={disabled}
          onClick={() => setView("html")}
        >
          HTML
        </button>
      </div>
      <input type="hidden" name={name} value={html} />
      <input type="hidden" name={`${name}Mode`} value={view} />
      {view === "html" ? (
        <textarea
          className={s.textarea}
          aria-label={`${label} HTML`}
          rows={10}
          value={html}
          onChange={(event) => setHtml(event.target.value)}
          maxLength={1000000}
          spellCheck={false}
          disabled={disabled}
          style={{ fontFamily: "monospace" }}
        />
      ) : (
        <RichEmailEditor
          label={label}
          value={
            /<(?:table|td|div)\b|<img[^>]+src=["\']https?:/i.test(html)
              ? signatureBlock(html)
              : html
          }
          format="html"
          signature
          disabled={disabled}
          onChange={(value) => setHtml(expandSignatureBlocks(value))}
        />
      )}
      <small className={s.fieldHint}>Live preview</small>
      <SignaturePreview html={html} title={`${label} preview`} />
    </div>
  );
}

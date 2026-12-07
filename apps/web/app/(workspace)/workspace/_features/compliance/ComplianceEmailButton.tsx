"use client";
import { useState } from "react";
import Link from "next/link";
import { useData } from "../../_components/data";
import {
  complianceEmailStepKey,
  type ComplianceEmailContext,
} from "../../../../../../../packages/matters/src/compliance/model";
import type { Template } from "../emails/email-model";
export type OpenReadyEmail = (
  templateId: string,
  context: ComplianceEmailContext,
) => void;
export function ComplianceEmailButton({
  side,
  rowId,
  disabled,
  open,
}: {
  side: "buyer" | "seller";
  rowId: string;
  disabled: boolean;
  open?: OpenReadyEmail;
}) {
  const query = useData<Template[]>("/api/v1/communications/templates");
  const [choice, setChoice] = useState("");
  const templates = (query.data || []).filter(
    (t) =>
      [side, "both"].includes(t.side) &&
      t.linkedStepKey === complianceEmailStepKey,
  );
  const id = templates.length === 1 ? templates[0].id : choice;
  return (
    <div>
      {query.error && <p role="alert">{query.error}</p>}
      {templates.length > 1 && (
        <label>
          Ready for review template
          <select value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Choose a template</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        disabled={disabled || !id || !open}
        onClick={() => open?.(id, { side, rowId })}
      >
        Send "Ready for review" email
      </button>
      {!query.loading && !templates.length && (
        <p>
          Link your template to “Compliance: Email agent, file is ready to
          submit.” in <Link href="/workspace/settings">Settings</Link>. Opening
          the composer does not send an email.
        </p>
      )}
    </div>
  );
}

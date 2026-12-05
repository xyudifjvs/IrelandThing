"use client";
import { useState } from "react";
import { mutate, useData } from "../../_components/data";
import s from "../../_components/workspace.module.css";
type Requests = {
  linkConfigured: boolean;
  deliveryConfigured: boolean;
  settingsRevision: number | null;
  requests: {
    inquiryId: string;
    state: string;
    createdAt: string;
    name: string;
    email: string;
  }[];
};
const labels: Record<string, string> = {
  waiting_link: "Agreement email is waiting on the service agreement link.",
  waiting_delivery:
    "Agreement email is waiting for email delivery to be configured.",
  ready: "Agreement email is ready to send.",
  queued: "Agreement email queued.",
  accepted: "Agreement email sent.",
  failed: "Agreement email delivery failed. Check delivery before retrying.",
  needs_review: "Agreement email needs review before retrying.",
  not_required: "No service agreement required.",
  cancelled: "Agreement email cancelled.",
};
export function AgreementEmailRequests({
  rosterAgentId,
}: {
  rosterAgentId?: string;
}) {
  const query = useData<Requests>(
    `/api/v1/communications/agreement-requests${rosterAgentId ? `?rosterAgentId=${encodeURIComponent(rosterAgentId)}` : ""}`,
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const ready = query.data?.requests.filter((r) => r.state === "ready") || [];
  if (rosterAgentId && query.data?.requests.length === 0) return null;
  return (
    <section style={{ margin: "16px 0" }} aria-label="Service agreement emails">
      {!rosterAgentId && <h4>Service agreement emails</h4>}
      {query.error && (
        <p role="alert" className={s.error}>
          {query.error}
        </p>
      )}
      {query.data && !query.data.linkConfigured && (
        <p className={s.fieldHint}>
          Agreement emails are waiting on the service agreement link. Requests
          are saved. Add the link in Settings, then send waiting emails when
          you're ready.
        </p>
      )}
      {query.data?.linkConfigured && !query.data.deliveryConfigured && (
        <p className={s.fieldHint}>
          Email delivery is unavailable. Requests are saved; no agreement emails
          will be sent.
        </p>
      )}
      {rosterAgentId &&
        query.data?.requests.map((r) => (
          <p key={r.inquiryId} className={s.fieldHint}>
            {new Date(r.createdAt).toLocaleDateString()} ·{" "}
            {labels[r.state] || r.state}
          </p>
        ))}
      {!rosterAgentId && query.data && (
        <p className={s.fieldHint}>
          {
            query.data.requests.filter((r) =>
              ["waiting_link", "waiting_delivery", "ready"].includes(r.state),
            ).length
          }{" "}
          waiting · {ready.length} ready. Saving the link does not send waiting
          emails.
        </p>
      )}
      {ready.length > 0 && (
        <button
          type="button"
          className={s.buttonSmall}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            setMessage("");
            try {
              const result = await mutate<{ queued: number }>(
                "/api/v1/communications/agreement-requests/send",
                {
                  expectedSettingsRevision: query.data!.settingsRevision,
                  ...(rosterAgentId
                    ? { requestIds: ready.map((r) => r.inquiryId) }
                    : {}),
                },
              );
              setMessage(`${result.queued} agreement email(s) queued.`);
              await query.refresh();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Queuing…" : "Send waiting agreement emails"}
        </button>
      )}
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

"use client";
import { useState } from "react";
import Link from "next/link";
import {
  useData,
  mutate,
} from "../../../(workspace)/workspace/_components/data";
import { usePortalSession } from "../_views/portal-session";
import { draftSummary, type IntakeDraft } from "../_components/draft-summary";
import s from "./drafts.module.css";
export default function DraftsPage() {
  const actor = usePortalSession();
  const query = useData<IntakeDraft[]>(
    actor?.role === "agent" ? "/api/v1/intake/drafts" : null,
  );
  const [deleting, setDeleting] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const date = (v: string) =>
    new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (actor?.role !== "agent") return null;
  return (
    <div className={s.main}>
      <h1>Your drafts</h1>
      {(error || query.error) && <p role="alert">{error || query.error}</p>}
      {query.loading ? (
        <p role="status">Loading drafts…</p>
      ) : !query.data?.length ? (
        <p>You don't have any drafts.</p>
      ) : (
        query.data.map((d) => {
          const info = draftSummary(d);
          return (
            <article key={d.id} className={s.card}>
              <div>
                <span className={s.badge}>Draft · {info.side}</span>
                <h2>{info.title}</h2>
                <p>
                  Saved {date(d.updatedAt)} · Step {info.step} of 6
                  {info.unnamed ? ` · Started ${date(d.createdAt)}` : ""}
                </p>
              </div>
              <div className={s.actions}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDeleting(d.id)}
                >
                  Delete
                </button>
                <Link href={"/portal/intake?draft=" + encodeURIComponent(d.id)}>
                  Continue
                </Link>
              </div>
              {deleting === d.id && (
                <div
                  role="alertdialog"
                  aria-label="Delete this draft?"
                  className={s.confirm}
                >
                  <p>Delete this draft?</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDeleting(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      try {
                        await mutate(
                          "/api/v1/intake/drafts/" + encodeURIComponent(d.id),
                          { expectedRevision: d.revision },
                          "DELETE",
                        );
                        setDeleting(null);
                        await query.refresh();
                        window.dispatchEvent(new Event("weatherly:drafts"));
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </article>
          );
        })
      )}
    </div>
  );
}

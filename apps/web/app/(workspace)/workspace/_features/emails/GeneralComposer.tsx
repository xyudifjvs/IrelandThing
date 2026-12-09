"use client";
import { useLiveData } from "../../../../_components/useLiveData";
import { useEffect, useRef, useState } from "react";
import { mutate, useData } from "../../_components/data";
import { RichEmailEditor, RichEmailPreview } from "./RichEmailEditor";
import type { Template } from "./email-model";
import { editorEmailHtml } from "../../../../../../../packages/communications/src/email-body";
import s from "../../_components/workspace.module.css";
const addresses = (text: string) =>
  text
    .split(/[;,\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
type Preview = {
  subject: string;
  body: string;
  previewHtml: string;
  previewFingerprint: string;
  fromEmail: string;
};
export function GeneralComposer({
  initialTemplateId,
  todoId,
}: {
  initialTemplateId?: string;
  todoId?: string;
}) {
  const templates = useData<Template[]>("/api/v1/communications/templates"),
    history = useLiveData<
      { id: string; subject: string; status: string; sentAt: string | null }[]
    >("/api/v1/communications/general/emails", undefined, true);
  const [template, setTemplate] = useState(initialTemplateId || ""),
    [sender, setSender] = useState("weatherly"),
    [to, setTo] = useState(""),
    [cc, setCc] = useState(""),
    [subject, setSubject] = useState(""),
    [body, setBody] = useState(""),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [refreshPreview, setRefreshPreview] = useState(0);
  const [preview, setPreview] = useState<(Preview & { key: string }) | null>(
      null,
    ),
    [saved, setSaved] = useState<{
      key: string;
      id: string;
      revision: number;
      status: string;
    } | null>(null);
  const loaded = useRef(""),
    lock = useRef(false);
  function choose(id: string) {
    setTemplate(id);
    setConfirmed(false);
    setMessage("");
    const t = templates.data?.find((t) => t.id === id && t.side === "general");
    if (t) {
      setSender(t.sendFromBusiness || "weatherly");
      setTo(t.defaultTo?.join(", ") || "");
      setSubject(t.subject);
      setBody(editorEmailHtml(t.body, t.bodyFormat));
    }
  }
  useEffect(() => {
    if (
      initialTemplateId &&
      templates.data &&
      loaded.current !== initialTemplateId
    ) {
      loaded.current = initialTemplateId;
      choose(initialTemplateId);
    }
  }, [initialTemplateId, templates.data]);
  const payload = {
      sendFromBusiness: sender,
      to: addresses(to),
      cc: addresses(cc),
      subject,
      body,
      templateId: template || null,
      todoId: todoId || null,
    },
    key = JSON.stringify(payload);
  useEffect(() => {
    let live = true;
    setConfirmed(false);
    setError("");
    const timer = setTimeout(() => {
      void mutate<Preview>(
        "/api/v1/communications/general/preview",
        JSON.parse(key),
      )
        .then((p) => {
          if (live) setPreview({ ...p, key });
        })
        .catch((e) => {
          if (live) {
            setPreview(null);
            setError((e as Error).message);
          }
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, refreshPreview]);
  const current = preview?.key === key ? preview : null;
  return (
    <section className={s.section} aria-label="General email composer">
      <div className={s.sectionHead}>
        <h2>Compose an email · General</h2>
      </div>
      <div className={s.sectionBody}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (lock.current || !confirmed || !current) return;
            lock.current = true;
            setBusy(true);
            setError("");
            try {
              let d =
                saved?.key === key + ":" + current.previewFingerprint
                  ? saved
                  : null;
              if (!d) {
                const created = await mutate<{
                  id: string;
                  revision: number;
                  status: string;
                }>("/api/v1/communications/general/drafts", {
                  ...payload,
                  previewFingerprint: current.previewFingerprint,
                });
                d = { ...created, key: key + ":" + current.previewFingerprint };
                setSaved(d);
              }
              const result = await mutate<{
                id: string;
                revision: number;
                status: string;
              }>(`/api/v1/communications/general/drafts/${d.id}/send`, {
                revision: d.revision,
                confirmed: true,
              });
              setSaved({
                ...result,
                key: key + ":" + current.previewFingerprint,
              });
              setMessage(
                todoId
                  ? "Email queued. The to-do will be checked off once sending is confirmed."
                  : "Email queued.",
              );
              await history.refresh();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
              lock.current = false;
            }
          }}
        >
          <fieldset
            disabled={busy}
            style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
          >
            <div className={s.formGrid}>
              <label className={s.field}>
                Send from
                <select
                  className={s.select}
                  value={sender}
                  onChange={(e) => setSender(e.target.value)}
                >
                  <option value="hto">
                    Home Team Ohio (office@hometeamohio.com)
                  </option>
                  <option value="weatherly">
                    Weatherly TC (ireland@weatherlytc.com)
                  </option>
                </select>
              </label>
              <label className={s.field}>
                General template (optional)
                <select
                  className={s.select}
                  value={template}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">No template · Write a one-off email</option>
                  {templates.data
                    ?.filter((t) => t.side === "general")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className={s.field}>
                To
                <input
                  className={s.input}
                  required
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
              <label className={s.field}>
                Cc
                <input
                  className={s.input}
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                />
              </label>
              <label className={s.field}>
                Subject
                <input
                  className={s.input}
                  required
                  maxLength={998}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </label>
            </div>
            <label className={s.field}>Message</label>
            <RichEmailEditor
              label="General email message"
              value={body}
              onChange={setBody}
              general
              format="html"
            />
            <p className={s.fieldHint}>
              Available field: <code>{"{{week_of}}"}</code> · Monday of the
              current week. The matching saved signature is added below.
            </p>
            <h3>Preview</h3>
            <button
              type="button"
              className={s.buttonSmall}
              onClick={() => setRefreshPreview((n) => n + 1)}
            >
              Refresh preview
            </button>
            {current && (
              <>
                <p>From: {current.fromEmail}</p>
                <p>Subject: {current.subject}</p>
                <RichEmailPreview html={current.previewHtml} />
              </>
            )}
            <label className={s.todo}>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I reviewed the sender, recipients and message.
            </label>
            {error && (
              <p className={s.error} role="alert">
                {error}
              </p>
            )}
            {message && (
              <p className={s.notice} role="status">
                {message}
              </p>
            )}
            <button
              className={s.button}
              disabled={
                busy ||
                !confirmed ||
                !current ||
                !to.trim() ||
                !subject.trim() ||
                !body.trim() ||
                (saved?.key === key + ":" + current?.previewFingerprint &&
                  saved.status !== "draft")
              }
            >
              {busy ? "Preparing…" : "Send"}
            </button>
          </fieldset>
        </form>
        {error.includes("Authorize sender verification") && (
          <button
            className={s.buttonSmall}
            onClick={async () => {
              try {
                const r = await mutate<{ url: string }>(
                  "/api/v1/communications/general/authorize-senders",
                  {},
                );
                window.location.assign(r.url);
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Authorize sender verification
          </button>
        )}
        {history.data?.some((e) =>
          ["queued", "sending", "delivery_unknown"].includes(e.status),
        ) && (
          <section aria-label="Pending General emails">
            <h3>Pending emails</h3>
            {history.data
              .filter((e) =>
                ["queued", "sending", "delivery_unknown"].includes(e.status),
              )
              .map((e) => (
                <p key={e.id}>
                  <strong>General</strong> · {e.subject} ·{" "}
                  {e.status === "delivery_unknown"
                    ? "Delivery needs review"
                    : e.status}
                  {["sending", "delivery_unknown"].includes(e.status) && (
                    <button
                      type="button"
                      className={s.buttonSmall}
                      onClick={async () => {
                        try {
                          await mutate(
                            `/api/v1/communications/general/drafts/${e.id}/reconcile`,
                            {},
                          );
                          await history.refresh();
                        } catch (err) {
                          setError((err as Error).message);
                        }
                      }}
                    >
                      Check delivery
                    </button>
                  )}
                </p>
              ))}
          </section>
        )}
        {history.data?.some((e) => e.status === "sent") && (
          <section aria-label="General sent emails">
            <h3>Sent emails</h3>
            {history.data
              .filter((e) => e.status === "sent")
              .map((e) => (
                <p key={e.id}>
                  <strong>General</strong> · {e.subject} · Sent
                </p>
              ))}
          </section>
        )}
      </div>
    </section>
  );
}

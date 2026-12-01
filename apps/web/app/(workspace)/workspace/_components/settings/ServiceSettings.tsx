"use client";
import { useState } from "react";
import { useData, mutate } from "../data";
import s from "../workspace.module.css";
type Values = {
  offerClosingGifts: boolean;
  weatherlyBusinessEmail: string;
  htoBusinessEmail: string;
  revision: number;
};
export default function ServiceSettings() {
  const q = useData<Values>("/api/v1/service-settings");
  const [edit, setEdit] = useState<Values | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const value = edit ?? q.data;
  function change(patch: Partial<Values>) {
    if (value) {
      setEdit({ ...value, ...patch });
      setSaved(false);
    }
  }
  return (
    <section className={s.section}>
      <div className={s.sectionHead}>
        <div>
          <h2>Services and business emails</h2>
          <p>
            Control closing gift availability and the contact addresses shown in
            agent timeline notes.
          </p>
        </div>
      </div>
      <form
        className={s.sectionBody}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!value || busy) return;
          setBusy(true);
          setError("");
          setSaved(false);
          try {
            await mutate(
              "/api/v1/service-settings",
              {
                revision: value.revision,
                offerClosingGifts: value.offerClosingGifts,
                weatherlyBusinessEmail: value.weatherlyBusinessEmail,
                htoBusinessEmail: value.htoBusinessEmail,
              },
              "PATCH",
            );
            await q.refresh();
            setEdit(null);
            setSaved(true);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {q.loading && <p>Loading service settings…</p>}
        {(q.error || error) && (
          <p role="alert" className={s.error}>
            {error || q.error}
          </p>
        )}
        {value && (
          <fieldset
            disabled={busy}
            style={{ border: 0, padding: 0, margin: 0 }}
          >
            <label>
              <input
                type="checkbox"
                checked={value.offerClosingGifts}
                onChange={(e) =>
                  change({ offerClosingGifts: e.target.checked })
                }
              />{" "}
              Offer closing gifts
            </label>
            <p className={s.fieldHint}>
              Off hides gift pricing, selection and ordering. Saved gift
              questions and existing transaction answers are kept.
            </p>
            <div className={s.formGrid}>
              <label className={s.field}>
                Weatherly TC — Business email
                <input
                  className={s.input}
                  type="email"
                  required
                  maxLength={254}
                  value={value.weatherlyBusinessEmail}
                  onChange={(e) =>
                    change({ weatherlyBusinessEmail: e.target.value })
                  }
                />
              </label>
              <label className={s.field}>
                Home Team Ohio — Business email
                <input
                  className={s.input}
                  type="email"
                  required
                  maxLength={254}
                  value={value.htoBusinessEmail}
                  onChange={(e) => change({ htoBusinessEmail: e.target.value })}
                />
              </label>
            </div>
            <p className={s.fieldHint}>
              These addresses are displayed on the agent portal. They do not
              connect Gmail or change email senders.
            </p>
            <button className={s.button} disabled={!edit}>
              {busy ? "Saving…" : "Save service settings"}
            </button>
          </fieldset>
        )}
        {saved && (
          <p role="status" className={s.notice}>
            Service settings saved.
          </p>
        )}
      </form>
    </section>
  );
}

"use client";
import { useState } from "react";
import { mutate, useData } from "../../_components/data";
import s from "../../_components/workspace.module.css";
import type { Template } from "../emails/email-model";
export type Recurring = {
  id: string;
  name: string;
  weekday: number;
  localTime: string;
  templateId: string | null;
  enabled: boolean;
  revision: number;
  pendingWeekday: number | null;
  pendingTime: string | null;
  effectiveWeek: string | null;
};
const days = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
export function RecurringTodos({
  creating,
  onClose,
}: {
  creating: boolean;
  onClose: () => void;
}) {
  const query = useData<Recurring[]>("/api/v1/private-notes/recurring"),
    templates = useData<Template[]>("/api/v1/communications/templates");
  const [editing, setEditing] = useState<Recurring | null>(null),
    [adding, setAdding] = useState(creating),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const refresh = async () => {
    await query.refresh();
  };
  return (
    <section className={s.section} aria-label="Recurring to-dos">
      <div className={s.sectionBody}>
        <h2>Recurring to-dos</h2>
        <p className={s.fieldHint}>
          Weekly times are Eastern Time. These create to-dos only and never send
          email.
        </p>
        {(adding || editing) && (
          <form
            key={editing?.id || "new"}
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              setBusy(true);
              setError("");
              const f = new FormData(e.currentTarget);
              try {
                await mutate(
                  `/api/v1/private-notes/recurring${editing ? "/" + editing.id : ""}`,
                  {
                    name: String(f.get("name")),
                    weekday: Number(f.get("weekday")),
                    localTime: String(f.get("localTime")),
                    templateId: String(f.get("templateId") || "") || null,
                    enabled: f.get("enabled") === "on",
                    ...(editing ? { expectedRevision: editing.revision } : {}),
                  },
                  editing ? "PATCH" : "POST",
                );
                setEditing(null);
                setAdding(false);
                await refresh();
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className={s.formGrid}>
              <label className={s.field}>
                Name
                <input
                  className={s.input}
                  name="name"
                  required
                  maxLength={250}
                  defaultValue={editing?.name}
                />
              </label>
              <label className={s.field}>
                Repeats weekly on
                <select
                  className={s.select}
                  name="weekday"
                  defaultValue={
                    editing?.pendingWeekday ?? editing?.weekday ?? 1
                  }
                >
                  {days.map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className={s.field}>
                Time (Eastern)
                <input
                  className={s.input}
                  name="localTime"
                  type="time"
                  required
                  defaultValue={
                    editing?.pendingTime ?? editing?.localTime ?? "09:00"
                  }
                />
              </label>
              <label className={s.field}>
                Template (optional)
                <select
                  className={s.select}
                  name="templateId"
                  defaultValue={editing?.templateId || ""}
                >
                  <option value="">No template</option>
                  {templates.data
                    ?.filter((t) => t.side === "general")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <label className={s.todo}>
              <input
                name="enabled"
                type="checkbox"
                defaultChecked={editing?.enabled ?? true}
              />
              On
            </label>
            {editing && (
              <p className={s.fieldHint}>
                Day and time changes take effect next week.
              </p>
            )}
            <div className={s.formRow}>
              <button className={s.button} disabled={busy}>
                Save recurring to-do
              </button>
              <button
                type="button"
                className={s.buttonSecondary}
                disabled={busy}
                onClick={() => {
                  setAdding(false);
                  setEditing(null);
                  onClose();
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
        {query.error && (
          <p role="alert" className={s.error}>
            {query.error}
          </p>
        )}
        {!adding && !editing && query.data?.length === 0 && (
          <p>No recurring to-dos yet.</p>
        )}
        {query.data?.map((r) => (
          <div key={r.id} className={s.sectionBody}>
            <strong>{r.name}</strong>
            <p>
              {days[r.weekday]} · {r.localTime} Eastern ·{" "}
              {r.enabled ? "On" : "Off"}
            </p>
            {r.effectiveWeek && (
              <p className={s.fieldHint}>
                From next week: {days[r.pendingWeekday!]} · {r.pendingTime}
              </p>
            )}
            <div className={s.formRow}>
              <button
                className={s.buttonSmall}
                disabled={busy}
                onClick={() => {
                  setAdding(false);
                  setEditing(r);
                }}
              >
                Edit
              </button>
              <button
                className={s.buttonSmall}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    await mutate(
                      `/api/v1/private-notes/recurring/${r.id}`,
                      {
                        name: r.name,
                        weekday: r.pendingWeekday ?? r.weekday,
                        localTime: r.pendingTime ?? r.localTime,
                        templateId: r.templateId,
                        enabled: !r.enabled,
                        expectedRevision: r.revision,
                      },
                      "PATCH",
                    );
                    await refresh();
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {r.enabled ? "Turn off" : "Turn on"}
              </button>
              <button
                className={s.buttonSmall}
                disabled={busy}
                onClick={async () => {
                  if (!window.confirm("Delete this recurring to-do?")) return;
                  setBusy(true);
                  setError("");
                  try {
                    await mutate(
                      `/api/v1/private-notes/recurring/${r.id}`,
                      { expectedRevision: r.revision },
                      "DELETE",
                    );
                    await refresh();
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
          </div>
        ))}
      </div>
    </section>
  );
}

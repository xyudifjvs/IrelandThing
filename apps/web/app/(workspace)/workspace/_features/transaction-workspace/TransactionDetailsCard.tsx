"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, mutate, useData } from "../../_components/data";
import s from "../../_components/workspace.module.css";
import styles from "./file-workspace.module.css";

type Detail = { key: string; label: string; value: string };
function DetailInput({
  field,
  matterId,
  readOnly,
  onValueChange,
}: {
  field: Detail;
  matterId: string;
  readOnly: boolean;
  onValueChange: (key: string, value: string) => void;
}) {
  const [value, setValue] = useState(field.value);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const saved = useRef(field.value),
    latest = useRef(value),
    saving = useRef(false),
    alive = useRef(true);
  latest.current = value;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (latest.current === saved.current) {
      saved.current = field.value;
      setValue(field.value);
      onValueChange(field.key, field.value);
    }
  }, [field.value, field.key, onValueChange]);
  async function save() {
    if (readOnly || saving.current || latest.current === saved.current || error)
      return;
    saving.current = true;
    const sending = latest.current,
      expectedValue = saved.current;
    if (alive.current) setStatus("Saving…");
    try {
      await mutate(
        `/api/v1/communications/matters/${encodeURIComponent(matterId)}/details`,
        { key: field.key, value: sending, expectedValue },
        "PATCH",
      );
      saved.current = sending;
      if (alive.current)
        setStatus(latest.current === sending ? "Saved" : "Unsaved changes");
    } catch (failure) {
      if (alive.current) {
        setError((failure as Error).message);
        setStatus("Not saved");
      }
    } finally {
      saving.current = false;
      if (alive.current) setTick((count) => count + 1);
    }
  }
  useEffect(() => {
    if (value === saved.current || readOnly || error) return;
    const timer = setTimeout(() => void save(), 650);
    return () => clearTimeout(timer);
    // A successful save schedules any text typed while the request was in flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, tick, readOnly, error]);
  return (
    <label className={s.field} style={{ marginTop: 12 }}>
      {field.label}
      {field.key === "buyer_agent_commission" && (
        <span className={s.fieldHint}>
          Enter the buyer-agent commission for this transaction, such as 3% or a
          dollar amount. Saves as you type and fills your emails.
        </span>
      )}
      <textarea
        className={s.textarea}
        rows={3}
        maxLength={field.key === "mls_closing_instructions" ? 50000 : 8000}
        value={value}
        disabled={readOnly}
        onChange={(event) => {
          setValue(event.target.value);
          onValueChange(field.key, event.target.value);
          setStatus("Unsaved changes");
        }}
        onBlur={() => void save()}
      />
      <small>
        <code>{`{{${field.key}}}`}</code> <span role="status">{status}</span>
      </small>
      {error && (
        <span className={s.error} role="alert">
          {error}{" "}
          <button
            type="button"
            className={s.buttonSmall}
            onClick={() => {
              setError("");
              setTick((count) => count + 1);
            }}
          >
            Retry save
          </button>
          <button
            type="button"
            className={s.buttonSmall}
            onClick={async () => {
              try {
                const fields = await api<Detail[]>(
                  `/api/v1/communications/matters/${encodeURIComponent(matterId)}/details`,
                );
                const current = fields.find((entry) => entry.key === field.key);
                if (!current) return;
                saved.current = current.value;
                latest.current = current.value;
                setValue(current.value);
                onValueChange(field.key, current.value);
                setError("");
                setStatus("Saved value reloaded");
              } catch (failure) {
                setError((failure as Error).message);
              }
            }}
          >
            Reload saved value (replace my text)
          </button>
        </span>
      )}
    </label>
  );
}

export function TransactionDetailsCard({
  matterId,
  readOnly,
}: {
  matterId: string;
  readOnly: boolean;
}) {
  const query = useData<Detail[]>(
    `/api/v1/communications/matters/${encodeURIComponent(matterId)}/details`,
  );
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const onValueChange = useCallback((key: string, value: string) => {
    setDraftValues((current) =>
      current[key] === value ? current : { ...current, [key]: value },
    );
  }, []);
  const fields = [
    ...(query.data ?? []).filter(
      (field) => field.key !== "buyer_agent_commission",
    ),
    ...(query.data ?? []).filter(
      (field) => field.key === "buyer_agent_commission",
    ),
  ];
  const filled = fields.filter((field) =>
    (draftValues[field.key] ?? field.value).trim(),
  ).length;
  return (
    <details className={styles.detailsCard} aria-label="Transaction details">
      <summary>
        Details
        <span className={styles.filledCount}>
          {query.loading
            ? "Loading…"
            : query.error
              ? "Unavailable"
              : `${filled} of ${fields.length} filled`}
        </span>
      </summary>
      <div className={styles.detailsBody}>
        <p className={s.fieldHint}>
          Saves as you type. These values fill the matching email fields.
        </p>
        {query.loading && <p>Loading details…</p>}
        {query.error && (
          <p role="alert" className={s.error}>
            {query.error}
          </p>
        )}
        {fields.map((field) => (
          <DetailInput
            key={`${matterId}:${field.key}`}
            field={field}
            matterId={matterId}
            readOnly={readOnly}
            onValueChange={onValueChange}
          />
        ))}
      </div>
    </details>
  );
}

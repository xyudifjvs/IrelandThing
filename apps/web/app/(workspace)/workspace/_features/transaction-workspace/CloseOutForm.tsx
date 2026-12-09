"use client";
import { useState } from "react";
import s from "../../_components/workspace.module.css";
export function CloseOutForm({
  initialDate,
  closed = false,
  manual = false,
  save,
  cancel,
}: {
  initialDate: string;
  closed?: boolean;
  manual?: boolean;
  save: (date: string) => Promise<void>;
  cancel: () => void;
}) {
  const [date, setDate] = useState(initialDate),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <form
      className={s.panel}
      aria-label={closed ? "Edit close date" : "Close out file"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          await save(date);
        } catch (e) {
          setError(
            e instanceof Error ? e.message : "Could not save closing date.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>
        {closed
          ? "Edit close date"
          : manual
            ? "Close date"
            : "Close out this file"}
      </h3>
      <label className={s.field}>
        Actual closing date
        <input
          className={s.input}
          type="date"
          required
          value={date}
          disabled={busy}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <button className={s.button} disabled={busy}>
        {busy ? "Saving…" : closed || manual ? "Save close date" : "Close out"}
      </button>{" "}
      <button
        type="button"
        className={s.buttonSecondary}
        disabled={busy}
        onClick={cancel}
      >
        Cancel
      </button>
    </form>
  );
}

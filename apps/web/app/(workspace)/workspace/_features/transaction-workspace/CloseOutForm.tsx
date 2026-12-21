"use client";
import { priceField, readPrice } from "../hto-operations/model";
import { useState } from "react";
import s from "../../_components/workspace.module.css";
export function CloseOutForm({
  propertyAddress,
  initialDate,
  initialPrice,
  closed = false,
  manual = false,
  save,
  cancel,
}: {
  propertyAddress?: string;
  initialDate: string;
  initialPrice?: number | null;
  closed?: boolean;
  manual?: boolean;
  save: (date: string, price?: number | null) => Promise<void>;
  cancel: () => void;
}) {
  const [price, setPrice] = useState(priceField(initialPrice));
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
          await save(
            date,
            initialPrice === undefined ? undefined : readPrice(price),
          );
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
      {propertyAddress && <p className={s.muted}>{propertyAddress}</p>}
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
      {initialPrice !== undefined && (
        <label className={s.field}>
          Final sale price
          <input
            className={s.input}
            inputMode="decimal"
            value={price}
            disabled={busy}
            onChange={(event) => setPrice(event.target.value)}
          />
          {!closed && (
            <small>
              Filled in with the contract price. Change it if the price changed.
            </small>
          )}
        </label>
      )}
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

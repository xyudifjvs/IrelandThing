"use client";
import { useRef, useState } from "react";
import { mutate } from "../../_components/data";
import { useFileTodos, type TodoLink } from "./FileTodos";
import s from "../../_components/workspace.module.css";
import styles from "./private-notes.module.css";
export function TodoMarker({ link }: { link: TodoLink }) {
  const file = useFileTodos();
  const items =
    file?.query.data?.items.filter(
      (t) =>
        !t.completedAt &&
        !t.pinned &&
        t.link?.kind === link.kind &&
        t.link.id === link.id &&
        t.link.side === link.side,
    ) || [];
  if (!items.length) return null;
  return (
    <button
      type="button"
      className={styles.marker}
      onClick={() => file?.focus(items[0].id)}
    >
      {items.length} {items.length === 1 ? "to-do" : "to-dos"}
    </button>
  );
}
export function LinkedTodoForm({
  link,
  label,
  close,
}: {
  link: TodoLink;
  label: string;
  close: () => void;
}) {
  const file = useFileTodos(),
    [body, setBody] = useState(""),
    [dueDate, setDue] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <form
      className={styles.linkedForm}
      aria-label={`Add to-do for ${label}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file || busy) return;
        setBusy(true);
        setError("");
        try {
          await mutate("/api/v1/private-notes/todos", {
            matterId: file.matterId,
            body,
            dueDate: dueDate || null,
            link,
          });
          await file.query.refresh();
          close();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className={s.field}>
        To-do
        <textarea
          className={s.textarea}
          required
          maxLength={5000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={2}
        />
      </label>
      <div className={styles.addActions}>
        <label className={s.field}>
          Due date (optional)
          <input
            className={s.input}
            type="date"
            value={dueDate}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
        <button className={s.buttonSmall} disabled={busy || !body.trim()}>
          Add to-do
        </button>
        <button
          className={s.buttonSmall}
          type="button"
          disabled={busy}
          onClick={close}
        >
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
    </form>
  );
}
export function LinkedTodoTools({
  link,
  label,
  disabled = false,
}: {
  link: TodoLink;
  label: string;
  disabled?: boolean;
}) {
  const file = useFileTodos(),
    menu = useRef<HTMLDetailsElement>(null),
    [adding, setAdding] = useState(false);
  if (!file) return null;
  return (
    <>
      <TodoMarker link={link} />
      {!disabled && (
        <details ref={menu} className={styles.linkMenu}>
          <summary aria-label={`Actions for ${label}`}>⋯</summary>
          <button
            type="button"
            onClick={() => {
              if (menu.current) menu.current.open = false;
              setAdding(true);
            }}
          >
            Add to-do
          </button>
        </details>
      )}
      {adding && !disabled && (
        <LinkedTodoForm
          link={link}
          label={label}
          close={() => setAdding(false)}
        />
      )}
    </>
  );
}

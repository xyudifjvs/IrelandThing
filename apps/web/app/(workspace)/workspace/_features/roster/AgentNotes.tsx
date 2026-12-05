"use client";

import { useState } from "react";
import { mutate, useData } from "../../_components/data";
import s from "../../_components/workspace.module.css";
import styles from "./roster.module.css";
import { rosterDate, rosterEndpoint, type RosterDetail } from "./model";
import { useRosterConfirmation } from "./useRosterConfirmation";

type Note = { id: string; body: string; revision: number; createdAt: string };
export function AgentNotes({
  agent,
  materialize,
  onChanged,
}: {
  agent: RosterDetail;
  materialize: () => Promise<{ id: string }>;
  onChanged: (id: string) => Promise<void>;
}) {
  // A legacy contact has no stored roster ID until it is imported.
  return agent.source ? (
    <NotesEditor
      key={agent.id}
      materialize={materialize}
      onChanged={onChanged}
    />
  ) : (
    <StoredNotes key={agent.id} id={agent.id} />
  );
}
function StoredNotes({ id }: { id: string }) {
  const query = useData<Note[]>(
    `${rosterEndpoint}/${encodeURIComponent(id)}/notes`,
  );
  return (
    <NotesEditor
      id={id}
      notes={query.data || []}
      error={query.error}
      loading={query.loading}
      refresh={query.refresh}
    />
  );
}
function NotesEditor({
  id,
  notes = [],
  error: readError,
  loading,
  refresh,
  materialize,
  onChanged,
}: {
  id?: string;
  notes?: Note[];
  error?: string;
  loading?: boolean;
  refresh?: () => Promise<void>;
  materialize?: () => Promise<{ id: string }>;
  onChanged?: (id: string) => Promise<void>;
}) {
  const [body, setBody] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirmation = useRosterConfirmation();
  const endpoint = `${rosterEndpoint}/${encodeURIComponent(id || "")}/notes`;
  async function operate(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      await refresh?.();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save this note.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.detailSection} aria-label="Private notes">
      {confirmation.dialog}
      <div className={styles.notesHeader}>
        <h3>Notes</h3>
        <small>Private · only you can see these</small>
      </div>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (!body.trim()) return;
          void operate(async () => {
            const rosterId = id || (await materialize!()).id;
            await mutate(
              `${rosterEndpoint}/${encodeURIComponent(rosterId)}/notes`,
              { body },
            );
            setBody("");
            if (!id) await onChanged?.(rosterId);
          });
        }}
      >
        <textarea
          className={`${s.input} ${styles.noteInput}`}
          aria-label="Add a note about this agent"
          placeholder="Add a note about this agent…"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={10000}
          disabled={busy}
        />
        <div>
          <button className={s.buttonSmall} disabled={busy || !body.trim()}>
            Add note
          </button>
        </div>
      </form>
      {(error || readError) && (
        <p className={s.error} role="alert">
          {error || readError}
        </p>
      )}
      {readError && (
        <button
          type="button"
          className={styles.quiet}
          onClick={() => void refresh?.()}
        >
          Try again
        </button>
      )}
      {loading && !notes.length && <p role="status">Loading notes…</p>}
      {notes.map((note) => (
        <article className={styles.note} key={note.id}>
          <small>
            <time dateTime={note.createdAt}>{rosterDate(note.createdAt)}</time>
          </small>
          {editing === note.id ? (
            <form
              className={styles.form}
              onSubmit={(event) => {
                event.preventDefault();
                void operate(async () => {
                  await mutate(
                    `${endpoint}/${note.id}`,
                    { body: draft, expectedRevision: note.revision },
                    "PATCH",
                  );
                  setEditing(null);
                });
              }}
            >
              <textarea
                className={`${s.input} ${styles.noteInput}`}
                aria-label="Edit note"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                maxLength={10000}
                disabled={busy}
              />
              <div className={styles.actions}>
                <button
                  className={s.buttonSmall}
                  disabled={busy || !draft.trim()}
                >
                  Save note
                </button>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={busy}
                  onClick={() => setEditing(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <p>{note.body}</p>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={busy}
                  onClick={() => {
                    setEditing(note.id);
                    setDraft(note.body);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirmation.request({
                        title: "Delete this note?",
                        body: "This permanently deletes the private note.",
                        confirmLabel: "Delete note",
                      })
                    )
                      void operate(async () => {
                        await mutate(
                          `${endpoint}/${note.id}`,
                          { expectedRevision: note.revision },
                          "DELETE",
                        );
                      });
                  }}
                >
                  Delete
                </button>
              </div>
            </>
          )}
        </article>
      ))}
    </section>
  );
}

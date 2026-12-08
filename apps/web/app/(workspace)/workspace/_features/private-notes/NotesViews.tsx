"use client";
import { useState } from "react";
import { useLiveData } from "../../../../_components/useLiveData";
import { mutate } from "../../_components/data";
import {
  todoGroup,
  todoGroups,
  type TodoPage,
} from "../../../../../../../packages/matters/src/private-notes/todo-model";
import { PrivateTodoPanel } from "./PrivateTodoPanel";
import { PrivateScratchpad } from "./PrivateScratchpad";
import { TodoItem } from "./TodoItem";
import s from "../../_components/workspace.module.css";
import styles from "./private-notes.module.css";
export function NotesViews() {
  const [view, setView] = useState<"open" | "all">("open"),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const query = useLiveData<TodoPage>(
    "/api/v1/private-notes/todos?view=open",
    undefined,
    true,
  );
  return (
    <>
      <div className={styles.viewToggle} role="group" aria-label="Notes view">
        <button
          className={view === "open" ? s.button : s.buttonSecondary}
          aria-pressed={view === "open"}
          onClick={() => setView("open")}
        >
          Open to-dos · {query.data?.total ?? "…"}
        </button>
        <button
          className={view === "all" ? s.button : s.buttonSecondary}
          aria-pressed={view === "all"}
          onClick={() => setView("all")}
        >
          All notes
        </button>
      </div>
      {view === "all" ? (
        <div className={s.twoCol}>
          <PrivateScratchpad />
          <PrivateTodoPanel />
        </div>
      ) : (
        <section className={s.section} aria-label="Open to-dos">
          <div className={s.sectionBody}>
            {error && (
              <p role="alert" className={s.error}>
                {error}
              </p>
            )}
            {query.error && <p role="alert">Could not load your to-dos.</p>}
            {query.loading && !query.data && (
              <p role="status">Loading to-dos…</p>
            )}
            {query.data?.total === 0 && (
              <p className={s.muted}>No open to-dos on active files.</p>
            )}
            {todoGroups.map((group) => {
              const items = (query.data?.items || []).filter(
                (t) => todoGroup(t) === group,
              );
              return items.length ? (
                <div className={styles.todoGroup} key={group}>
                  <h2>{group}</h2>
                  <ul className={styles.todos}>
                    {items.map((item) => (
                      <TodoItem
                        key={item.id}
                        item={item}
                        busy={!!busy}
                        open
                        controls={false}
                        change={async (patch) => {
                          if (busy) return;
                          setBusy(item.id);
                          setError("");
                          try {
                            await mutate(
                              `/api/v1/private-notes/todos/${item.id}`,
                              { expectedRevision: item.revision, ...patch },
                              "PATCH",
                            );
                            await query.refresh();
                          } catch (e) {
                            setError((e as Error).message);
                            await query.refresh();
                          } finally {
                            setBusy("");
                          }
                        }}
                      />
                    ))}
                  </ul>
                </div>
              ) : null;
            })}
          </div>
        </section>
      )}
    </>
  );
}

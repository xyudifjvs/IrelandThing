"use client";
import Link from "next/link";
import { Pin } from "lucide-react";
import {
  todoDate,
  todoToday,
  todoUrgency,
  type Todo,
} from "../../../../../../../packages/matters/src/private-notes/todo-model";
import { useFileTodos } from "./FileTodos";
import styles from "./private-notes.module.css";
export function TodoItem({
  item,
  busy,
  change,
  remove,
  file = false,
  open = false,
  controls = true,
}: {
  item: Todo;
  busy: boolean;
  change: (patch: { completed?: boolean; pinned?: boolean }) => void;
  remove?: () => void;
  file?: boolean;
  open?: boolean;
  controls?: boolean;
}) {
  const ctx = useFileTodos(),
    url = `/workspace/transactions/${encodeURIComponent(item.matterId || "")}?todo=${encodeURIComponent(item.id)}`;
  const dateText = item.dueDate
    ? (item.recurringDueAt && Date.parse(item.recurringDueAt) < Date.now()
        ? "Overdue · "
        : "") +
      "Due " +
      todoDate(item.dueDate)
    : open
      ? "added " +
        todoDate(
          todoToday(new Date(item.createdAt), item.matter?.deadlineTimeZone),
        )
      : "";
  const dateClass =
    !item.completedAt && !item.pinned ? styles[todoUrgency(item)] : undefined;
  const property =
    item.matter?.propertyAddress ||
    (item.matterId ? "Attached transaction" : "General");
  const caption = (
    <>
      {property}
      {item.link ? ` · ${item.link.label}` : ""}
      {dateText && (
        <>
          {" "}
          · <span className={dateClass}>{dateText}</span>
        </>
      )}
    </>
  );
  return (
    <li
      id={"todo-" + item.id}
      className={`${styles.todo} ${ctx?.highlight === item.id ? styles.highlight : ""}`}
    >
      <div className={styles.toggle}>
        {!item.pinned && (
          <input
            type="checkbox"
            aria-label={`Complete to-do: ${item.body}`}
            checked={!!item.completedAt}
            disabled={busy}
            onChange={(e) => change({ completed: e.target.checked })}
          />
        )}
        <div className={styles.itemText}>
          {open && item.matterId ? (
            <Link href={url}>{item.body}</Link>
          ) : (
            <span
              className={
                item.completedAt && !item.pinned ? styles.completed : undefined
              }
            >
              {item.body}
            </span>
          )}
          {file ? (
            <>
              {item.link && (
                <small className={styles.caption}>{item.link.label}</small>
              )}
              {dateText && (
                <small className={`${styles.caption} ${dateClass || ""}`}>
                  {dateText}
                </small>
              )}
            </>
          ) : (
            <small className={styles.caption}>
              {item.matterId &&
              (open ||
                ["listing", "under_contract", "closing"].includes(
                  item.matter?.stage || "",
                )) ? (
                <Link href={url}>{caption}</Link>
              ) : (
                caption
              )}
            </small>
          )}
        </div>
      </div>
      {item.recurringId && item.generalTemplateId && !item.completedAt && (
        <Link
          className={styles.pin}
          href={`/workspace/inbox?generalTemplateId=${encodeURIComponent(item.generalTemplateId)}&todoId=${encodeURIComponent(item.id)}`}
        >
          Write email
        </Link>
      )}
      {controls && (
        <div className={styles.itemActions}>
          <button
            type="button"
            className={styles.pin}
            aria-label={`${item.pinned ? "Unpin" : "Pin"} to-do: ${item.body}`}
            aria-pressed={item.pinned}
            disabled={busy}
            onClick={() => change({ pinned: !item.pinned })}
          >
            <Pin size={14} fill={item.pinned ? "currentColor" : "none"} />
          </button>
          {remove && (
            <button
              type="button"
              className={styles.deleteItem}
              aria-label={`Delete note: ${item.body.slice(0, 80)}`}
              disabled={busy}
              onClick={remove}
            >
              ×
            </button>
          )}
        </div>
      )}
    </li>
  );
}

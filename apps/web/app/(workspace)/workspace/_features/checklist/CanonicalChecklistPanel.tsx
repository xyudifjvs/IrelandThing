import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { mutate } from "../../_components/data";
import type { TransactionAction } from "../../_components/transaction-controls";
import { CanonicalChecklistStep } from "./CanonicalChecklistStep";
import {
  ChecklistDateEditor,
  type DateEditorDraft,
} from "./ChecklistDateEditor";
import {
  displayDate,
  isChecklistTask,
  isComplete,
  type ChecklistMatter,
  type ChecklistTaskRecord,
} from "./canonical-checklist-model";
import s from "./canonical-checklist.module.css";

function ChecklistTable({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div
      className={s.tableScroll}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className={s.table} aria-label={label}>
        <colgroup>
          <col className={s.checkColumn} />
          <col className={s.dueColumn} />
          <col className={s.stepColumn} />
          <col />
          <col className={s.statusColumn} />
          <col className={s.menuColumn} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <span className={s.srOnly}>Complete</span>
            </th>
            {["Due", "Step", "Details", "Status"].map((heading) => (
              <th scope="col" key={heading}>
                <span className={s.columnHeader}>{heading}</span>
              </th>
            ))}
            <th scope="col">
              <span className={s.srOnly}>Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function CanonicalChecklistPanel({
  matter,
  busy,
  act,
  onComplete,
  renderAfterStep,
}: {
  matter: ChecklistMatter;
  busy: boolean;
  act: TransactionAction;
  onComplete?: (stepKey: string) => void;
  renderAfterStep?: (task: ChecklistTaskRecord) => ReactNode;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    const interval = window.setInterval(update, 30_000);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", update);
    };
  }, []);
  const [hideCompleted, setHideCompleted] = useState(false);
  const [dateDraft, setDateDraft] = useState<DateEditorDraft | null>(null);
  const [adding, setAdding] = useState(false);
  const [dateCapable, setDateCapable] = useState(true);
  const tasks = (matter.tasks ?? []).filter(isChecklistTask);
  const labels = Object.fromEntries(
    tasks.map(({ stepKey, title }) => [stepKey, title]),
  );
  const skipped = tasks.filter(
    (task) => task.status === "not_applicable",
  ).length;
  const complete = tasks.filter(isComplete).length;
  const readOnly = ["closed", "terminated", "archived"].includes(
    matter.stage ?? "",
  );
  const acceptance = matter.acceptanceDate
    ? { date: matter.acceptanceDate, instant: matter.acceptanceAt }
    : null;
  const base = `/api/v1/matters/${matter.id}/tasks`;
  // Applying an actual delivery date can itself complete the HOA step.
  const actualKey =
    dateDraft?.kind === "set" && dateDraft.target.kind === "actual"
      ? dateDraft.target.key
      : null;
  const completingByDate = actualKey
    ? tasks.find((task) => task.stepKey === actualKey && !isComplete(task))
    : undefined;

  function addStep(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void act("checklist-add", async () => {
      await mutate(base, {
        title: String(data.get("title") || "").trim(),
        dateCapable,
        dueDate: dateCapable ? String(data.get("dueDate") || "") || null : null,
      });
      setAdding(false);
      setDateCapable(true);
    });
  }

  function moveTask(from: number, to: number) {
    const taskIds = tasks.map((task) => task.id);
    const [id] = taskIds.splice(from, 1);
    taskIds.splice(to, 0, id);
    return mutate(`${base}/reorder`, {
      expectedRevision: matter.revision,
      taskIds,
    });
  }

  function renderTask(task: ChecklistTaskRecord) {
    const index = tasks.findIndex((item) => item.id === task.id);
    const afterStep = renderAfterStep?.(task);
    if (hideCompleted && !afterStep && isComplete(task)) return null;
    return (
      <CanonicalChecklistStep
        key={task.id}
        task={task}
        matterId={matter.id}
        timeZone={matter.deadlineTimeZone}
        labels={labels}
        now={now}
        busy={busy}
        readOnly={readOnly}
        act={act}
        editDate={setDateDraft}
        onComplete={onComplete}
        afterStep={afterStep}
        moveUp={index ? () => moveTask(index, index - 1) : undefined}
        moveDown={
          index < tasks.length - 1
            ? () => moveTask(index, index + 1)
            : undefined
        }
      />
    );
  }

  return (
    <section className={s.panel} aria-labelledby="canonical-checklist-heading">
      <div className={s.heading}>
        <div>
          <h2 id="canonical-checklist-heading">Transaction checklist</h2>
          <p>
            {complete} of {tasks.length - skipped} done
            {skipped ? ` · ${skipped} not needed` : ""}
          </p>
        </div>
        <label className={s.check}>
          <input
            type="checkbox"
            checked={hideCompleted}
            onChange={(event) => setHideCompleted(event.target.checked)}
          />
          Hide completed
        </label>
      </div>
      <div className={s.acceptance}>
        <span>Acceptance date</span>
        {readOnly ? (
          <span>{displayDate(acceptance, matter.deadlineTimeZone)}</span>
        ) : (
          <button
            className={s.dateButton}
            type="button"
            disabled={busy}
            aria-label="Edit acceptance date"
            onClick={() =>
              setDateDraft({
                kind: "set",
                target: { kind: "acceptance" },
                value: acceptance,
              })
            }
          >
            {acceptance
              ? displayDate(acceptance, matter.deadlineTimeZone)
              : "Add date"}
          </button>
        )}
      </div>
      {dateDraft && !readOnly && (
        <ChecklistDateEditor
          key={JSON.stringify(dateDraft)}
          draft={dateDraft}
          matterId={matter.id}
          revision={matter.revision}
          timeZone={matter.deadlineTimeZone}
          labels={labels}
          act={
            completingByDate && onComplete
              ? (key, save) =>
                  act(key, async () => {
                    await save();
                    onComplete(completingByDate.stepKey);
                  })
              : act
          }
          busy={busy}
          onClose={() => setDateDraft(null)}
        />
      )}
      <ChecklistTable label="Transaction checklist steps">
        {tasks
          .filter((task) => task.status !== "not_applicable")
          .map(renderTask)}
      </ChecklistTable>
      {!readOnly &&
        (adding ? (
          <form className={s.editor} onSubmit={addStep}>
            <label>
              Step title
              <input name="title" required maxLength={300} />
            </label>
            <label className={s.check}>
              <input
                type="checkbox"
                checked={dateCapable}
                onChange={(event) => setDateCapable(event.target.checked)}
              />
              This step can have a due date
            </label>
            {dateCapable && (
              <label>
                Due date (optional)
                <input name="dueDate" type="date" />
              </label>
            )}
            <div className={s.actions}>
              <button disabled={busy}>Add step</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setAdding(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button
            className={s.textButton}
            type="button"
            disabled={busy}
            onClick={() => setAdding(true)}
          >
            + Add step
          </button>
        ))}
      {skipped > 0 && (
        <details className={s.notNeeded}>
          <summary>{skipped} not needed</summary>
          <ChecklistTable label="Not-needed checklist steps">
            {tasks
              .filter((task) => task.status === "not_applicable")
              .map(renderTask)}
          </ChecklistTable>
        </details>
      )}
    </section>
  );
}

import { TodoMarker, LinkedTodoForm } from "../private-notes/LinkedTodo";
import { useId, useRef, useState, type ReactNode } from "react";
import { mutate } from "../../_components/data";
import type { TransactionAction } from "../../_components/transaction-controls";
import type { DateEditorDraft } from "./ChecklistDateEditor";
import {
  ChecklistStepEditor,
  type StepEditorKind,
} from "./ChecklistStepEditor";
import {
  actualDateValue,
  displayDate,
  dueDateValue,
  isComplete,
  ruleText,
  type ChecklistTaskRecord,
} from "./canonical-checklist-model";
import s from "./canonical-checklist.module.css";
import portfolioStyles from "../portfolio/portfolio.module.css";
import { dueDateParts, dueInDays, dueStatus } from "./checklist-presentation";
import {
  checklistMoney,
  checklistWording,
  scheduledAppointment,
} from "../../../../../../../packages/matters/src/checklist/display";

export function CanonicalChecklistStep({
  task,
  matterId,
  timeZone,
  labels,
  busy,
  readOnly,
  act,
  editDate,
  moveUp,
  moveDown,
  onComplete,
  afterStep,
  now,
}: {
  task: ChecklistTaskRecord;
  matterId: string;
  timeZone: string | null;
  labels: Record<string, string>;
  busy: boolean;
  readOnly: boolean;
  act: TransactionAction;
  editDate: (draft: DateEditorDraft) => void;
  moveUp?: () => Promise<unknown>;
  moveDown?: () => Promise<unknown>;
  onComplete?: (stepKey: string) => void;
  afterStep?: ReactNode;
  now: Date;
}) {
  const [addingTodo, setAddingTodo] = useState(false);
  const todoLink = { kind: "checklist" as const, id: task.id };
  const [editor, setEditor] = useState<StepEditorKind | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  function closeMenu(action: () => void) {
    menu.current?.hidePopover();
    menuTrigger.current?.focus();
    action();
  }
  function toggleMenu() {
    const popup = menu.current,
      trigger = menuTrigger.current;
    if (!popup || !trigger) return;
    if (popup.matches(":popover-open")) return closeMenu(() => {});
    popup.showPopover();
    const anchor = trigger.getBoundingClientRect();
    const size = popup.getBoundingClientRect();
    setMenuPosition({
      left: Math.max(
        8,
        Math.min(anchor.right - size.width, window.innerWidth - size.width - 8),
      ),
      top:
        anchor.bottom + size.height + 4 <= window.innerHeight - 8
          ? anchor.bottom + 4
          : Math.max(8, anchor.top - size.height - 4),
    });
  }
  function openEditor(kind: StepEditorKind) {
    closeMenu(() => setEditor(kind));
  }
  const done = isComplete(task);
  const skipped = task.status === "not_applicable";
  const due = dueDateValue(task);
  const actual = actualDateValue(task);
  const dateParts = dueDateParts(task.dueDate);
  const statusLabel = dueStatus(task.dueDate, done, now, timeZone);
  const daysAway = dueInDays(task.dueDate, now, timeZone);
  const overdue = !done && !skipped && daysAway !== null && daysAway < 0;
  const urgent =
    !done && !skipped && daysAway !== null && daysAway >= 0 && daysAway <= 5;
  const dueTime =
    due?.instant && timeZone
      ? new Intl.DateTimeFormat("en-US", {
          timeZone,
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(due.instant))
      : "";
  const note = task.note ?? task.details?.note;
  const scheduledAt = task.appointmentAt ?? task.details?.appointmentAt;
  const isHoaDelivery = task.stepKey === "condo_hoa_docs_provided";
  const mayEdit = !readOnly && !busy && !!task.revision;
  const rule = ruleText(task.dateRule, labels);
  const moneyStep = [
    "earnest_money_due",
    "home_warranty",
    "home_warranty_ordered",
  ].includes(task.stepKey);
  const money = checklistMoney(
    task.details && Object.hasOwn(task.details, "amountCents")
      ? task.details.amountCents
      : (task.details?.earnestMoneyCents ?? task.details?.homeWarrantyCents),
  );
  const company =
    task.details?.holder ??
    task.details?.company ??
    task.details?.earnestMoneyHolder ??
    task.details?.homeWarrantyCompany;
  const moneyLine = [
    money,
    company
      ? `${task.stepKey === "earnest_money_due" ? "held by " : ""}${company}`
      : "",
    rule,
  ]
    .filter(Boolean)
    .join(" · ");
  const wording = checklistWording(task, task.stepKey);
  const shownWording =
    task.details?.dateWording ||
    ["closing", "final_walkthrough", "possession"].includes(task.stepKey)
      ? wording
      : "";

  const scheduleText = task.details?.scheduled
    ? [
        "Scheduled",
        scheduledAt
          ? scheduledAppointment(scheduledAt, timeZone || "America/New_York")
          : task.details.appointmentText || "Details to come",
        task.details.appointmentPlace,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const detailText = skipped
    ? ""
    : [
        task.dateCapable && shownWording,
        moneyStep && moneyLine,
        dueTime && `Due at ${dueTime}`,
        !moneyStep && rule,
        note,
        scheduleText,
        isHoaDelivery &&
          actual &&
          `Delivered · ${displayDate(actual, timeZone)}`,
      ]
        .filter(Boolean)
        .join(" · ");

  function updateStatus(status: string) {
    void act(task.id, async () => {
      await mutate(
        `/api/v1/matters/${matterId}/tasks/${task.id}`,
        { expectedRevision: task.revision, status },
        "PATCH",
      );
      if (status === "completed" && !done) onComplete?.(task.stepKey);
    });
  }

  function openActual() {
    editDate({
      kind: "set",
      target: { kind: "actual", key: task.stepKey },
      value: actual,
    });
  }

  return (
    <>
      <tr
        className={s.step}
        data-status={skipped ? "not-needed" : done ? "complete" : "open"}
      >
        <td className={s.checkCell}>
          {skipped ? (
            <span className={s.skippedCheck} aria-hidden="true" />
          ) : (
            <input
              className={s.completionCheck}
              type="checkbox"
              aria-label={`Mark ${task.title} complete`}
              checked={done}
              disabled={!mayEdit}
              onChange={(event) =>
                updateStatus(event.target.checked ? "completed" : "pending")
              }
            />
          )}
        </td>
        <td className={s.dueCell}>
          {(() => {
            const contents = dateParts ? (
              <>
                <span className={s.dateValue}>
                  {dateParts.month[0] + dateParts.month.slice(1).toLowerCase()}{" "}
                  {dateParts.day}
                </span>{" "}
                <span className={s.dateWeekday}>{dateParts.weekday}</span>
              </>
            ) : (
              <span className={s.emptyDate}>—</span>
            );
            const label = `${task.title}: ${due ? `${displayDate(due, timeZone)} (${due.date})` : "No due date"}`;
            return !skipped && task.dateCapable && !done && !readOnly ? (
              <button
                className={s.dueDate}
                type="button"
                disabled={!mayEdit}
                aria-label={`Edit due date for ${task.title}`}
                title={label}
                onClick={() =>
                  editDate({
                    kind: "set",
                    target: { kind: "step", key: task.stepKey },
                    value: due,
                  })
                }
              >
                {contents}
              </button>
            ) : (
              <span className={s.dueDate} aria-label={label} title={label}>
                {contents}
              </span>
            );
          })()}
        </td>
        <td className={s.stepCell}>
          <strong className={s.stepTitle} title={task.title}>
            {task.title}
          </strong>
          <TodoMarker link={todoLink} />
        </td>
        <td className={s.detailsCell}>
          <div className={s.detailsContent}>
            <span className={s.detailsText} title={detailText || undefined}>
              {detailText}
            </span>
            <div className={s.detailsActions}>
              {!skipped && task.details?.scheduled && !readOnly && (
                <button
                  className={s.textButton}
                  type="button"
                  disabled={!mayEdit}
                  onClick={() => setEditor("appointment")}
                >
                  {scheduledAt ? "Edit appointment" : "Schedule"}
                </button>
              )}
              {!skipped && isHoaDelivery && (actual || done) && !readOnly && (
                <button
                  className={s.textButton}
                  type="button"
                  disabled={!mayEdit}
                  onClick={openActual}
                >
                  {actual ? "Edit delivery date" : "Add delivery date"}
                </button>
              )}
              {skipped && !readOnly && (
                <button
                  className={s.textButton}
                  type="button"
                  disabled={!mayEdit}
                  onClick={() => updateStatus("pending")}
                >
                  Needed after all
                </button>
              )}
            </div>
          </div>
        </td>
        <td className={s.statusCell}>
          {urgent && <span className={s.statusDot} aria-hidden="true" />}
          <span
            className={
              done || skipped
                ? s.quietStatus
                : overdue
                  ? portfolioStyles.overdue
                  : undefined
            }
          >
            {skipped ? "Not needed" : overdue ? "Overdue" : statusLabel}
          </span>
        </td>
        <td className={s.menuCell}>
          {!readOnly && (
            <>
              <button
                ref={menuTrigger}
                className={s.menuTrigger}
                type="button"
                aria-label={`Actions for ${task.title}`}
                aria-expanded={menuOpen}
                aria-controls={menuId}
                onClick={toggleMenu}
              >
                ⋯
              </button>
              <div
                ref={menu}
                id={menuId}
                popover="auto"
                className={s.menuActions}
                style={menuPosition}
                onToggle={(event) => setMenuOpen(event.newState === "open")}
                onKeyDown={(event) => {
                  if (event.key === "Escape") closeMenu(() => {});
                }}
              >
                <button
                  type="button"
                  disabled={!mayEdit}
                  onClick={() => closeMenu(() => setAddingTodo(true))}
                >
                  Add to-do
                </button>
                <button
                  type="button"
                  disabled={!mayEdit}
                  onClick={() => openEditor("title")}
                >
                  Edit step
                </button>
                {!skipped && task.dateCapable && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() => openEditor("wording")}
                  >
                    {task.details?.dateWording
                      ? "Edit date display text"
                      : "Add date display text"}
                  </button>
                )}
                {!skipped && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() => openEditor("note")}
                  >
                    {note ? "Edit note" : "Add note"}
                  </button>
                )}
                {!skipped && moneyStep && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() => openEditor("money")}
                  >
                    {money || company ? "Edit" : "Add"}{" "}
                    {task.stepKey === "earnest_money_due"
                      ? "amount and holder"
                      : "warranty amount and company"}
                  </button>
                )}
                {!skipped && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() =>
                      closeMenu(() => updateStatus("not_applicable"))
                    }
                  >
                    Mark not needed
                  </button>
                )}
                {!done && !skipped && task.dateCapable && due && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() =>
                      closeMenu(() =>
                        editDate({ kind: "extend", key: task.stepKey }),
                      )
                    }
                  >
                    Extend
                  </button>
                )}
                {moveUp && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() => closeMenu(() => void act(task.id, moveUp))}
                  >
                    Move up
                  </button>
                )}
                {moveDown && (
                  <button
                    type="button"
                    disabled={!mayEdit}
                    onClick={() => closeMenu(() => void act(task.id, moveDown))}
                  >
                    Move down
                  </button>
                )}
              </div>
            </>
          )}
        </td>
      </tr>
      {addingTodo && !readOnly && (
        <tr className={s.auxiliaryRow}>
          <td colSpan={6}>
            <LinkedTodoForm
              link={todoLink}
              label={task.title}
              close={() => setAddingTodo(false)}
            />
          </td>
        </tr>
      )}
      {editor && !readOnly && (
        <tr className={s.auxiliaryRow}>
          <td colSpan={6}>
            <ChecklistStepEditor
              key={editor}
              kind={editor}
              task={task}
              matterId={matterId}
              timeZone={timeZone}
              busy={busy}
              act={act}
              onClose={() => setEditor(null)}
            />
          </td>
        </tr>
      )}
      {afterStep && (
        <tr className={s.auxiliaryRow}>
          <td colSpan={6}>{afterStep}</td>
        </tr>
      )}
    </>
  );
}

"use client";
import { LinkedTodoTools } from "../private-notes/LinkedTodo";
import {
  ComplianceEmailButton,
  type OpenReadyEmail,
} from "./ComplianceEmailButton";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  complianceComplete,
  complianceCounts,
  complianceDate,
  complianceStatusText,
  reviewSubmissions,
  signatureGroups,
  signerChoices,
  terminationUsed,
  type ComplianceFolder,
  type ComplianceOperation,
  type ComplianceRow,
  type ComplianceSnapshot,
} from "../../../../../../../packages/matters/src/compliance/model";
import { useCompliance } from "./useCompliance";
import s from "./compliance.module.css";

type Save = (
  operation: ComplianceOperation,
  delay?: number,
) => Promise<boolean>;
function AutoText({
  value,
  label,
  placeholder,
  disabled,
  onChange,
  flush,
}: {
  value: string;
  label: string;
  placeholder?: string;
  disabled: boolean;
  onChange: (value: string) => void;
  flush: () => unknown;
}) {
  const [text, setText] = useState(value),
    saved = useRef(value),
    latest = useRef(value);
  latest.current = text;
  useEffect(() => {
    if (latest.current === saved.current) {
      setText(value);
      saved.current = value;
    } else if (latest.current === value) saved.current = value;
  }, [value]);
  return (
    <input
      aria-label={label}
      value={text}
      placeholder={placeholder}
      maxLength={label.startsWith("Note for") ? 5000 : 200}
      disabled={disabled}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value);
      }}
      onBlur={() => void flush()}
    />
  );
}
function StatusPanel({
  row,
  disabled,
  save,
  flush,
  close,
  side,
  openReadyEmail,
}: {
  row: ComplianceRow;
  disabled: boolean;
  save: Save;
  flush: () => unknown;
  close: () => void;
  side: "buyer" | "seller";
  openReadyEmail?: OpenReadyEmail;
}) {
  return (
    <div className={s.statusPanel} aria-label={`Status for ${row.name}`}>
      <div className={s.choices} role="group" aria-label="Document status">
        {(row.review
          ? [
              ["not_started", "Not started"],
              ["waiting_agent", "Waiting on agent to submit"],
              ["submitted", "Submitted"],
              ["not_needed", "Not needed"],
            ]
          : row.emailReviewId
            ? [
                ["not_started", "Not started"],
                ["done", "Done"],
                ["not_needed", "Not needed"],
              ]
            : [
                ["not_started", "Not started"],
                ["done", "Done"],
                ["waiting", "Waiting on signatures"],
                ["not_needed", "Not needed"],
              ]
        ).map(([status, label]) => (
          <button
            key={status}
            type="button"
            aria-pressed={row.status === status}
            disabled={disabled}
            onClick={() =>
              void save({
                type: "row",
                rowId: row.id,
                patch: { status: status as ComplianceRow["status"] },
              })
            }
          >
            {label}
          </button>
        ))}
      </div>
      {row.status === "waiting" && (
        <div className={s.signers}>
          <p>Who still needs to sign? Pick all that apply</p>
          <div
            className={s.choices}
            role="group"
            aria-label="Who still needs to sign"
          >
            {signerChoices.map((person) => (
              <button
                key={person}
                type="button"
                disabled={disabled}
                aria-pressed={row.signers.includes(person)}
                onClick={() =>
                  void save({
                    type: "row",
                    rowId: row.id,
                    patch: {
                      signers: row.signers.includes(person)
                        ? row.signers.filter((name) => name !== person)
                        : [...row.signers, person],
                    },
                  })
                }
              >
                {person}
              </button>
            ))}
          </div>
          <label>
            Someone else (type it)
            <AutoText
              value={row.otherSigner}
              label={`Someone else for ${row.name}`}
              disabled={disabled}
              onChange={(otherSigner) =>
                void save(
                  { type: "row", rowId: row.id, patch: { otherSigner } },
                  650,
                )
              }
              flush={flush}
            />
          </label>
        </div>
      )}
      {row.emailReviewId && (
        <ComplianceEmailButton
          side={side}
          rowId={row.id}
          disabled={disabled}
          open={openReadyEmail}
        />
      )}
      <div className={s.panelActions}>
        <button
          type="button"
          onClick={() => {
            void flush();
            close();
          }}
        >
          Close
        </button>
        {row.custom && (
          <button
            type="button"
            className={s.remove}
            disabled={disabled}
            onClick={() =>
              void save({ type: "remove", rowId: row.id }).then((ok) => {
                if (ok) close();
              })
            }
          >
            Remove this row
          </button>
        )}
      </div>
    </div>
  );
}
function AddItem({
  folder,
  disabled,
  save,
}: {
  folder: ComplianceFolder;
  disabled: boolean;
  save: Save;
}) {
  const [adding, setAdding] = useState(false),
    [name, setName] = useState("");
  if (!adding)
    return (
      <button
        className={s.textButton}
        type="button"
        disabled={disabled}
        onClick={() => setAdding(true)}
      >
        {folder.id === "05" ? "+ Add addendum" : "+ Add item"}
      </button>
    );
  return (
    <form
      className={s.addItem}
      aria-label={`Add item to ${folder.name}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim() || disabled) return;
        if (await save({ type: "add", folderId: folder.id, name })) {
          setName("");
          setAdding(false);
        }
      }}
    >
      <input
        autoFocus
        aria-label={`Item name for ${folder.name}`}
        placeholder={
          folder.id === "05"
            ? "e.g. Closing date extension, FHA Amendatory Clause"
            : "Item name"
        }
        maxLength={300}
        value={name}
        disabled={disabled}
        onChange={(e) => setName(e.target.value)}
      />
      <button disabled={disabled || !name.trim()}>Add</button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setName("");
          setAdding(false);
        }}
      >
        Cancel
      </button>
    </form>
  );
}
export function ComplianceSummary({
  snapshot,
}: {
  snapshot: ComplianceSnapshot;
}) {
  const waiting = snapshot.folders
    .flatMap((folder) => folder.items)
    .filter((row) => row.status === "waiting").length;
  const groups = signatureGroups(snapshot.folders);
  return (
    <div className={s.summaryCards}>
      <section className={s.summaryCard} aria-label="Waiting on signatures">
        <div className={s.cardTitle}>
          <h3>Waiting on signatures</h3>
          <span className={s.count}>{waiting}</span>
        </div>
        {groups.length ? (
          groups.map(({ person, items }) => (
            <div className={s.person} key={person}>
              <strong>{person}</strong>
              <ul>
                {items.map(({ folderId, row }) => (
                  <li key={row.id}>
                    {folderId} · {row.name}
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <p>Nobody right now.</p>
        )}
      </section>
      <section className={s.summaryCard} aria-label="Submit for review">
        <h3>Submit for review</h3>
        <ul className={s.submissions}>
          {reviewSubmissions(snapshot.folders).map(
            ({ folderId, folderName, row }) => (
              <li key={folderId}>
                <span>
                  {folderId} · {folderName}
                </span>
                <strong>
                  {row.status === "submitted"
                    ? complianceStatusText(row)
                    : row.status === "waiting_agent"
                      ? "Waiting on agent"
                      : row.status === "not_needed"
                        ? "Not needed"
                        : "Not yet"}
                </strong>
              </li>
            ),
          )}
        </ul>
        <p className={s.hint}>
          Fills in when you check off a 'Submit for review' row.
        </p>
      </section>
    </div>
  );
}
export function ComplianceTable({
  snapshot,
  disabled,
  noteDisabled,
  preferenceDisabled,
  save,
  flush,
  openReadyEmail,
}: {
  snapshot: ComplianceSnapshot;
  openReadyEmail?: OpenReadyEmail;
  disabled: boolean;
  noteDisabled: boolean;
  preferenceDisabled: boolean;
  save: Save;
  flush: () => unknown;
}) {
  const [openRow, setOpenRow] = useState<string | null>(null);
  const { preferences } = snapshot;
  return (
    <div
      className={s.tableScroll}
      role="region"
      aria-label="Compliance checklist; scroll horizontally on small screens"
      tabIndex={0}
    >
      <table className={s.table}>
        <colgroup>
          <col className={s.checkCol} />
          <col className={s.documentCol} />
          <col className={s.statusCol} />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <span className={s.srOnly}>Complete</span>
            </th>
            {["Document", "Status", "Note"].map((title) => (
              <th key={title} scope="col">
                <span className={s.columnHeader}>{title}</span>
              </th>
            ))}
          </tr>
        </thead>
        {snapshot.folders.map((folder) => {
          const expanded = preferences.openFolders.includes(folder.id),
            counts = complianceCounts(folder.items);
          const rows = folder.items.filter(
            (row) =>
              !(preferences.hideCompleted && complianceComplete(row)) &&
              !(preferences.hideNotNeeded && row.status === "not_needed"),
          );
          const description = !folder.items.length
            ? "None yet"
            : folder.id === "08" && !terminationUsed(folder)
              ? "Only if needed"
              : `${counts.done} of ${counts.total}${counts.waiting ? ` · ${counts.waiting} waiting` : ""}${counts.total > 0 && counts.done === counts.total ? " ✓" : ""}`;
          return (
            <Fragment key={folder.id}>
              <tbody>
                <tr className={s.folder}>
                  <th colSpan={4}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={`compliance-folder-${folder.id}`}
                      onClick={() =>
                        void save({
                          type: "preferences",
                          patch: {
                            openFolders: expanded
                              ? preferences.openFolders.filter(
                                  (id) => id !== folder.id,
                                )
                              : [...preferences.openFolders, folder.id],
                          },
                        })
                      }
                      disabled={preferenceDisabled}
                    >
                      <span className={s.folderNumber}>{folder.id}</span>
                      <span className={s.folderName}>{folder.name}</span>
                      <span className={s.folderCount}>{description}</span>
                      <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                    </button>
                    {folder.description && (
                      <p title={folder.description}>{folder.description}</p>
                    )}
                  </th>
                </tr>
              </tbody>
              <tbody id={`compliance-folder-${folder.id}`} hidden={!expanded}>
                {rows.map((row) => (
                  <Fragment key={row.id}>
                    <tr
                      className={`${s.row} ${complianceComplete(row) ? s.done : ""} ${row.status === "not_needed" ? s.notNeeded : ""}`}
                    >
                      <td className={s.checkCell}>
                        <input
                          className={s.completionCheck}
                          type="checkbox"
                          aria-label={`Complete ${folder.id} · ${row.name}`}
                          checked={complianceComplete(row)}
                          disabled={disabled}
                          onChange={(e) =>
                            void save({
                              type: "row",
                              rowId: row.id,
                              patch: {
                                status: e.target.checked
                                  ? row.review
                                    ? "submitted"
                                    : "done"
                                  : "not_started",
                              },
                            })
                          }
                        />
                      </td>
                      <td className={s.documentName} title={row.name}>
                        {row.review ? (
                          <span className={s.reviewLabel}>
                            SUBMIT FOR REVIEW
                          </span>
                        ) : (
                          row.name
                        )}
                        <LinkedTodoTools
                          link={{
                            kind: "compliance",
                            id: row.id,
                            side: snapshot.side,
                          }}
                          label={`${folder.id} · ${row.name}`}
                          disabled={!snapshot.editable}
                        />
                      </td>
                      <td>
                        <button
                          className={`${s.status} ${["waiting", "waiting_agent"].includes(row.status) ? s.waiting : ""}`}
                          type="button"
                          disabled={disabled}
                          title={complianceStatusText(row)}
                          aria-expanded={openRow === row.id}
                          aria-label={`Set status for ${folder.id} · ${row.name}`}
                          onClick={() =>
                            setOpenRow(openRow === row.id ? null : row.id)
                          }
                        >
                          {row.status === "waiting" && (
                            <span aria-hidden="true">● </span>
                          )}
                          {complianceStatusText(row)}
                        </button>
                      </td>
                      <td>
                        <AutoText
                          label={`Note for ${folder.id} · ${row.name}`}
                          value={row.note}
                          disabled={noteDisabled}
                          placeholder="Add a note"
                          onChange={(note) =>
                            void save(
                              { type: "row", rowId: row.id, patch: { note } },
                              650,
                            )
                          }
                          flush={flush}
                        />
                      </td>
                    </tr>
                    {openRow === row.id && (
                      <tr className={s.panelRow}>
                        <td colSpan={4}>
                          <StatusPanel
                            row={row}
                            side={snapshot.side}
                            openReadyEmail={openReadyEmail}
                            disabled={disabled}
                            save={save}
                            flush={flush}
                            close={() => setOpenRow(null)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {!folder.items.length && (
                  <tr className={s.empty}>
                    <td colSpan={4}>Nothing added yet.</td>
                  </tr>
                )}
                {!!folder.items.length && !rows.length && (
                  <tr className={s.empty}>
                    <td colSpan={4}>All items are hidden by your filters.</td>
                  </tr>
                )}
                <tr className={s.addRow}>
                  <td colSpan={4}>
                    <AddItem folder={folder} disabled={disabled} save={save} />
                  </td>
                </tr>
              </tbody>
            </Fragment>
          );
        })}
      </table>
    </div>
  );
}
export function FileCompliance({
  matterId,
  openReadyEmail,
}: {
  matterId: string;
  openReadyEmail?: OpenReadyEmail;
}) {
  const { snapshot, loading, saving, error, save, flush, reload } =
    useCompliance(matterId);
  if (loading && !snapshot) return <p role="status">Opening Compliance…</p>;
  if (!snapshot)
    return (
      <div role="alert">
        <p>{error || "Compliance is unavailable."}</p>
        <button type="button" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    );
  const counts = complianceCounts(
    snapshot.folders
      .filter((folder) => folder.id !== "08")
      .flatMap((folder) => folder.items),
  );
  const waitingAgent = snapshot.folders
    .flatMap((folder) => folder.items)
    .filter((row) => row.status === "waiting_agent").length;
  const disabled = !snapshot.editable || saving || !!error;
  return (
    <section className={s.panel} aria-label="Compliance">
      <div className={s.heading}>
        <div>
          <h2>Compliance</h2>
          <p>
            {counts.done} of {counts.total} done · {counts.waiting} waiting on
            signatures
            {waitingAgent ? ` · ${waitingAgent} waiting on agent` : ""}
          </p>
        </div>
        <div className={s.filters}>
          <label>
            <input
              type="checkbox"
              checked={snapshot.preferences.hideCompleted}
              disabled={saving || !!error}
              onChange={(e) =>
                void save({
                  type: "preferences",
                  patch: { hideCompleted: e.target.checked },
                })
              }
            />{" "}
            Hide completed
          </label>
          <label>
            <input
              type="checkbox"
              checked={snapshot.preferences.hideNotNeeded}
              disabled={saving || !!error}
              onChange={(e) =>
                void save({
                  type: "preferences",
                  patch: { hideNotNeeded: e.target.checked },
                })
              }
            />{" "}
            Hide not needed
          </label>
        </div>
      </div>
      {error && (
        <div role="alert" className={s.error}>
          <p>{error}</p>
          <button type="button" onClick={() => void reload()}>
            Reload saved Compliance
          </button>
        </div>
      )}
      {saving && (
        <p role="status" className={s.hint}>
          Saving…
        </p>
      )}
      {!snapshot.editable && <p className={s.hint}>This file is read-only.</p>}
      <ComplianceSummary snapshot={snapshot} />
      <ComplianceTable
        snapshot={snapshot}
        openReadyEmail={openReadyEmail}
        disabled={disabled}
        noteDisabled={!snapshot.editable || !!error}
        preferenceDisabled={saving || !!error}
        save={save}
        flush={flush}
      />
      <p className={s.libraryNote}>
        09 · Forms Library and 10 · Rejected Offers stay in Dotloop only. They
        aren't part of the file, so they aren't checked here.
      </p>
    </section>
  );
}

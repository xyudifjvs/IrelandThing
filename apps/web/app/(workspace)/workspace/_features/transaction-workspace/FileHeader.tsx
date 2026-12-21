import { useState } from "react";
import { address, date, label } from "../../_components/data";
import type { TransactionAction } from "../../_components/transaction-controls";
import s from "../../_components/workspace.module.css";
import {
  closingDate,
  fileClientNames,
  nextChecklistDate,
  type TransactionFile,
} from "./file-model";
import styles from "./file-workspace.module.css";
import { FileDetailsEditor } from "./FileDetailsEditor";

export function FileHeader({
  file,
  canEdit,
  busy,
  act,
}: {
  file: TransactionFile;
  canEdit: boolean;
  busy: boolean;
  act: TransactionAction;
}) {
  const [editingDetails, setEditingDetails] = useState(false);
  const clients = fileClientNames(file);
  const closing = closingDate(file);
  const next = nextChecklistDate(file);
  return (
    <header className={styles.header}>
      <div className={styles.headerSummary}>
        <div>
          <h1>{address(file)}</h1>
          <div className={styles.fileFacts}>
            {file.side && <span>{label(file.side)} side</span>}
            {!!clients.length && <span>{clients.join(", ")}</span>}

            {file.packageCode === "essentials" || file.packageCode === "complete" ? (
              <span className={styles.business} data-service={file.packageCode}>
                Contract to Close + Compliance
              </span>
            ) : !file.packageCode && (
              <span className={`${styles.business} ${styles.serviceMissing}`}>Service not set</span>
            )}
          </div>
        </div>
        <dl className={styles.dates}>
          {next &&
            !(
              next.dueDate === closing && next.title.toLowerCase() === "closing"
            ) && (
              <div>
                <dt>Next</dt>
                <dd>
                  {next.title} · {date(next.dueDate)}
                </dd>
              </div>
            )}
          <div>
            <dt>Closing</dt>
            <dd>{date(closing)}</dd>
          </div>
        </dl>
      </div>
      {canEdit && (
        <div className={s.formRow}>
          <button
            type="button"
            className={s.buttonSmall}
            disabled={busy}
            aria-expanded={editingDetails}
            aria-controls="edit-transaction-details"
            onClick={() => setEditingDetails(!editingDetails)}
          >
            {editingDetails
              ? "Hide transaction details"
              : "Edit transaction details"}
          </button>
        </div>
      )}
      {editingDetails && canEdit && (
        <FileDetailsEditor
          file={file}
          busy={busy}
          act={act}
          close={() => setEditingDetails(false)}
        />
      )}
    </header>
  );
}

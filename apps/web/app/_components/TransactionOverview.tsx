"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLiveData } from "./useLiveData";
import { api, mutate } from "../(workspace)/workspace/_components/data";
import {
  formatCents,
  type HtoAddress,
  type HtoClosingRow,
} from "../(workspace)/workspace/_features/hto-operations/model";
import { ClosingFactsForm } from "../(workspace)/workspace/_features/hto-operations/ClosingFactsForm";
import { CloseOutForm } from "../(workspace)/workspace/_features/transaction-workspace/CloseOutForm";
import s from "./transaction-overview.module.css";

const path = "/api/v1/portfolio/weatherly-operations";
const labels: Record<string, string> = {
  under_contract: "Under contract",
  closed: "Closed",
  terminated: "Terminated",
};
type Clients = HtoClosingRow["clients"];
type Row = {
  id: string;
  matterId: string | null;
  revision: number;
  property: string;
  agentId: string | null;
  agent: string | null;
  clients: string[];
  side: "buyer" | "seller";
  status: keyof typeof labels;
  actualCloseDate: string | null;
  contractCloseDate: string | null;
  scheduled: boolean;
  contractPrice: number | null;
  finalPrice: number | null;
  manual: { address: HtoAddress; clients: Clients } | null;
  editorClients?: Clients;
};
type View = {
  rows: Row[];
  page: number;
  limit: number;
  total: number;
  metrics: {
    closed: number;
    volume: string;
    active: number;
    closingSoon: number;
  };
  agents: { id: string; name: string }[];
};
type CloseEditor = {
  kind: "close";
  row: Row;
  expectedRevision: number;
  date: string;
  price: number | null;
};
type Editor = { kind: "facts"; row: Row | null } | CloseEditor;
export function shortCivilDate(value?: string | null) {
  if (!value) return "";
  const [year, month, day] = value.split("-");
  return `${Number(month)}/${Number(day)}/${year.slice(-2)}`;
}

export function ClosingCell({
  row,
}: {
  row: Pick<
    Row,
    "status" | "actualCloseDate" | "contractCloseDate" | "scheduled"
  >;
}) {
  const date =
    row.status === "closed"
      ? shortCivilDate(row.actualCloseDate)
      : row.status === "terminated"
        ? ""
        : shortCivilDate(row.contractCloseDate);
  return (
    <>
      {date
        ? row.status === "under_contract"
          ? `On or before ${date}`
          : date
        : "—"}
      {row.status === "under_contract" && row.scheduled && (
        <small className={s.scheduled}>Scheduled</small>
      )}
    </>
  );
}

function download(rows: Row[], operations: boolean) {
  const headings = operations
    ? ["Agent", "Clients", "Property", "Side", "Close date", "Price", "Status"]
    : ["Property", "Clients", "Side", "Status", "Close date", "Price"];
  const records = rows.map((row) => {
    const date =
      row.status === "closed"
        ? shortCivilDate(row.actualCloseDate)
        : row.status === "under_contract" && row.contractCloseDate
          ? `On or before ${shortCivilDate(row.contractCloseDate)}${row.scheduled ? " · Scheduled" : ""}`
          : "";
    const price = row.status === "closed" ? row.finalPrice : row.contractPrice;
    const priceText = price == null ? "" : formatCents(price);
    const status = labels[row.status];
    const side = row.side === "buyer" ? "Buyer" : "Seller";
    return operations
      ? [
          row.agent ?? "",
          row.clients.join(" & "),
          row.property,
          side,
          date,
          priceText,
          status,
        ]
      : [row.property, row.clients.join(" & "), side, status, date, priceText];
  });
  const csv = [headings, ...records]
    .map((row) =>
      row
        .map(
          (value) =>
            `"${(/^[\s\u0000-\u001f]*[=+\-@\t\r\n]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`,
        )
        .join(","),
    )
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob([csv + "\r\n"], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = operations
    ? "weatherly-operations.csv"
    : "your-transactions.csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function editRow(row: Row): HtoClosingRow & { finalPrice: number | null } {
  return {
    id: row.id,
    revision: row.revision,
    matterId: row.matterId,
    matterRevision: row.revision,
    canonicalDateEditable: true,
    agentRosterId: row.agentId,
    agentName: row.agent,
    clients: row.manual?.clients ?? row.editorClients ?? [],
    propertyAddress: row.property,
    address: row.manual?.address ?? null,
    side: row.side,
    status:
      row.status === "terminated"
        ? "fell_through"
        : row.status === "closed"
          ? "closed"
          : "under_contract",
    closeDate: row.actualCloseDate,
    actualCloseDate: row.actualCloseDate,
    checklistCloseDate: row.contractCloseDate,
    listedDate: null,
    purchasePriceCents: row.contractPrice,
    previousPriceCents: null,
    finalPrice: row.finalPrice,
    match: null,
  };
}

export function TransactionOverview({
  operations = false,
}: {
  operations?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState({
    status: "all",
    range: "this_year",
    side: "all",
    agent: "",
    page: "1",
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const [loadingEditor, setLoadingEditor] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(draft.trim());
      setFilter((current) => ({ ...current, page: "1" }));
    }, 250);
    return () => clearTimeout(timer);
  }, [draft]);
  const params = new URLSearchParams({ ...filter, q: search });
  if (!filter.agent) params.delete("agent");
  const view = useLiveData<View>(
    `${operations ? path : "/api/v1/portfolio/your-transactions"}?${params}`,
    undefined,
    true,
  );
  const data = view.data;
  const rows = data?.rows ?? [];
  const heading = operations ? "Weatherly Operations" : "Your Transactions";
  const apply = (patch: Partial<typeof filter>) =>
    setFilter((current) => ({ ...current, page: "1", ...patch }));
  const done = () => {
    setEditor(null);
    void view.refresh();
  };
  const href = (row: Row) =>
    row.matterId
      ? `${operations ? "/workspace" : "/portal"}/transactions/${encodeURIComponent(row.matterId)}`
      : "";
  const navigationPending = draft.trim() !== search || view.loading || !data;
  async function openClose(row: Row) {
    setError("");
    setLoadingEditor(true);
    try {
      if (row.matterId && row.status !== "closed") {
        const preview = await api<{
          expectedRevision: number;
          contractClosingDate: string | null;
          contractPriceCents: number | null;
        }>(`/api/v1/matters/${encodeURIComponent(row.matterId)}/close-out`);
        setEditor({
          kind: "close",
          row,
          expectedRevision: preview.expectedRevision,
          date: preview.contractClosingDate ?? "",
          price: preview.contractPriceCents,
        });
      } else
        setEditor({
          kind: "close",
          row,
          expectedRevision: row.revision,
          date: row.actualCloseDate ?? row.contractCloseDate ?? "",
          price: row.finalPrice ?? row.contractPrice,
        });
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not open close out.",
      );
    } finally {
      setLoadingEditor(false);
    }
  }
  async function saveClosing(
    action: CloseEditor,
    date: string,
    price?: number | null,
  ) {
    const { row, expectedRevision } = action;
    const closed = row.status === "closed";
    if (row.matterId)
      await mutate(
        `/api/v1/matters/${encodeURIComponent(row.matterId)}/${closed ? "actual-closing-date" : "close-out"}`,
        {
          expectedRevision,
          actualClosingDate: date,
          finalSalePriceCents: price,
        },
        closed ? "PATCH" : "POST",
      );
    else if (row.manual)
      await mutate(
        `${path}/rows/${row.id}`,
        {
          expectedRevision,
          address: row.manual.address,
          clients: row.manual.clients,
          side: row.side,
          agentRosterId: row.agentId,
          status: "closed",
          closeDate: date,
          listedDate: null,
          contractClosingDate: row.contractCloseDate,
          purchasePriceCents: row.contractPrice,
          finalSalePriceCents: price ?? row.contractPrice,
        },
        "PATCH",
      );
    done();
  }

  const metrics = data?.metrics;
  const tiles = metrics && (
    <dl className={s.metrics}>
      {[
        [operations ? "Closed" : "Closed this year", metrics.closed],
        ["Closed volume", formatCents(metrics.volume)],
        ["Under contract", metrics.active],
        ["Closing in the next 30 days", metrics.closingSoon],
      ].map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <section
      id={operations ? undefined : "transactions"}
      className={s.overview}
      aria-label={heading}
    >
      <div className={s.heading}>
        {operations ? <h1>{heading}</h1> : <h2>{heading}</h2>}
        <div className={s.actions}>
          {operations ? (
            <>
              <button
                onClick={() => setEditor({ kind: "facts", row: null })}
                className={s.button}
              >
                + Add a row
              </button>
              <button
                className={s.primary}
                disabled={navigationPending || !rows.length}
                onClick={() => download(rows, true)}
              >
                Download (CSV)
              </button>
            </>
          ) : (
            <Link className={s.primary} href="/portal/intake">
              New transaction
            </Link>
          )}
        </div>
      </div>
      {!operations && tiles}
      <div className={s.filters}>
        {operations ? (
          <label>
            Agent
            <select
              aria-label="Agent"
              value={filter.agent}
              onChange={(event) => apply({ agent: event.target.value })}
            >
              <option value="">All agents</option>
              {data?.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            Search
            <input
              type="search"
              maxLength={200}
              placeholder="Address or client name"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
        )}
        <label>
          Status
          <select
            aria-label="Status"
            value={filter.status}
            onChange={(event) => apply({ status: event.target.value })}
          >
            <option value="all">All statuses</option>
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {!operations && (
          <label>
            Side
            <select
              aria-label="Side"
              value={filter.side}
              onChange={(event) => apply({ side: event.target.value })}
            >
              <option value="all">All sides</option>
              <option value="buyer">Buyer</option>
              <option value="seller">Seller</option>
            </select>
          </label>
        )}
        <label>
          {operations ? "Close date" : "Year"}
          <select
            aria-label={operations ? "Close date" : "Year"}
            value={filter.range}
            onChange={(event) => apply({ range: event.target.value })}
          >
            {operations && (
              <>
                <option value="this_month">This month</option>
                <option value="last_month">Last month</option>
              </>
            )}
            <option value="this_year">This year</option>
            <option value="last_year">Last year</option>
            <option value="all_time">All time</option>
          </select>
        </label>
        {!operations && (
          <button
            className={s.button}
            disabled={navigationPending || !rows.length}
            onClick={() => download(rows, false)}
          >
            Download (CSV)
          </button>
        )}
      </div>
      {operations && tiles}
      {error && <p role="alert">{error}</p>}
      {editor?.kind === "facts" && (
        <ClosingFactsForm
          weatherly
          row={editor.row && editRow(editor.row)}
          agents={(data?.agents ?? []).map((agent) => ({
            ...agent,
            active: true,
          }))}
          done={done}
          cancel={() => setEditor(null)}
        />
      )}
      {editor?.kind === "close" && (
        <CloseOutForm
          key={editor.row.id}
          closed={editor.row.status === "closed"}
          propertyAddress={editor.row.property}
          initialDate={editor.date}
          initialPrice={editor.price}
          cancel={() => setEditor(null)}
          save={(date, price) => saveClosing(editor, date, price)}
        />
      )}
      {view.error && (
        <p role="alert">
          Could not load transactions.{" "}
          <button className={s.button} onClick={() => void view.refresh()}>
            Retry
          </button>
        </p>
      )}
      {view.loading && !data && <p role="status">Loading transactions…</p>}
      {data && rows.length === 0 && (
        <p role="status">No transactions match these filters.</p>
      )}
      {rows.length > 0 && (
        <div
          className={s.tableWrap}
          tabIndex={0}
          role="region"
          aria-label={heading + " table"}
        >
          <table className={s.table}>
            <thead>
              <tr>
                {(operations
                  ? [
                      "Agent",
                      "Clients",
                      "Property",
                      "Side",
                      "Close date",
                      "Price",
                      "Status",
                    ]
                  : [
                      "Property",
                      "Clients",
                      "Side",
                      "Status",
                      "Close date",
                      "Price",
                      "Open",
                    ]
                ).map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const property = (
                  <td data-label="Property">
                    {row.matterId ? (
                      <Link href={href(row)}>{row.property}</Link>
                    ) : (
                      row.property
                    )}
                  </td>
                );
                const clients = (
                  <td data-label="Clients">{row.clients.join(" & ") || "—"}</td>
                );
                const side = (
                  <td data-label="Side">
                    {row.side === "buyer" ? "Buyer" : "Seller"}
                  </td>
                );
                const status = (
                  <td data-label="Status">
                    <span className={s.pill} data-status={row.status}>
                      {labels[row.status]}
                    </span>
                    {operations && (
                      <div className={s.rowActions}>
                        <button
                          onClick={() => setEditor({ kind: "facts", row })}
                        >
                          Edit
                        </button>
                        {row.status !== "terminated" && (
                          <button
                            disabled={loadingEditor}
                            onClick={() => void openClose(row)}
                          >
                            {row.status === "closed"
                              ? "Edit close date"
                              : "Close out file"}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                );
                const date = (
                  <td data-label="Close date">
                    <ClosingCell row={row} />
                  </td>
                );
                const amount =
                  row.status === "closed" ? row.finalPrice : row.contractPrice;
                const price = (
                  <td data-label="Price">
                    {amount == null ? "—" : formatCents(amount)}
                    {row.status === "closed" &&
                      row.contractPrice != null &&
                      amount !== row.contractPrice && (
                        <small>was {formatCents(row.contractPrice)}</small>
                      )}
                  </td>
                );
                return (
                  <tr key={row.id}>
                    {operations ? (
                      <>
                        <td data-label="Agent">{row.agent || "—"}</td>
                        {clients}
                        {property}
                        {side}
                        {date}
                        {price}
                        {status}
                      </>
                    ) : (
                      <>
                        {property}
                        {clients}
                        {side}
                        {status}
                        {date}
                        {price}
                        <td data-label="Open">
                          <Link
                            href={href(row)}
                            className={s.button}
                            aria-label={`Open ${row.property}`}
                          >
                            Open
                          </Link>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && (
        <div className={s.footer}>
          <p>Closed files show the final sale price.</p>
          <div className={s.actions} aria-label="Transaction pages">
            <span>
              {data.total ? (data.page - 1) * data.limit + 1 : 0}–
              {Math.min(data.page * data.limit, data.total)} of {data.total}
            </span>
            <button
              className={s.button}
              disabled={navigationPending || data.page <= 1}
              onClick={() => apply({ page: String(data.page - 1) })}
            >
              Previous
            </button>
            <button
              className={s.button}
              disabled={
                navigationPending || data.page * data.limit >= data.total
              }
              onClick={() => apply({ page: String(data.page + 1) })}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

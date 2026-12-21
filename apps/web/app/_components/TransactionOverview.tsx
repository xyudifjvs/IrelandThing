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
import portalStyles from "../(portal)/portal/_components/portal.module.css";
import s from "./transaction-overview.module.css";

const path = "/api/v1/portfolio/weatherly-operations";
const periods = [
  ["this_month", "This month"],
  ["last_month", "Last month"],
  ["this_year", "This year"],
  ["last_year", "Last year"],
  ["all_time", "All time"],
] as const;
const historyStatuses = [
  ["all", "All files"],
  ["under_contract", "Under contract"],
  ["closed", "Closed"],
] as const;
const columns = {
  operations: [
    "Agent",
    "Property",
    "Clients",
    "Side",
    "Price",
    "Close date",
    "Status",
  ],
  agent: ["Property", "Clients", "Side", "Price", "Close date", "Status"],
};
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
  editorAddress?: HtoAddress | null;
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

type ClosingRow = Pick<
  Row,
  "status" | "actualCloseDate" | "contractCloseDate" | "scheduled"
>;

function closingText(row: ClosingRow) {
  if (row.status === "closed") return shortCivilDate(row.actualCloseDate);
  if (row.status !== "under_contract" || !row.contractCloseDate) return "";
  return `On or before ${shortCivilDate(row.contractCloseDate)}`;
}

function previousPriceText(row: Row, amount: number | null) {
  return row.status === "closed" &&
    row.contractPrice != null &&
    amount !== row.contractPrice
    ? `was ${formatCents(row.contractPrice)}`
    : "";
}

function propertyText(row: Row) {
  return row.property.trim() || "Address unavailable";
}

export function ClosingCell({ row }: { row: ClosingRow }) {
  return (
    <>
      {closingText(row) || "—"}
      {row.status === "under_contract" && row.scheduled && (
        <small className={s.scheduled}>Scheduled</small>
      )}
    </>
  );
}

function download(rows: Row[], operations: boolean) {
  const headings = operations ? columns.operations : columns.agent;
  const records = rows.map((row) => {
    const amount = row.status === "closed" ? row.finalPrice : row.contractPrice;
    const price = amount == null ? "" : formatCents(amount);
    const previousPrice = previousPriceText(row, amount);
    return [
      ...(operations ? [row.agent ?? ""] : []),
      propertyText(row),
      row.clients.join(" & "),
      row.side === "buyer" ? "Buyer" : "Seller",
      previousPrice ? price + "\n" + previousPrice : price,
      [closingText(row), row.scheduled ? "Scheduled" : ""]
        .filter(Boolean)
        .join(" · "),
      labels[row.status],
    ];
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
    address: row.manual?.address ?? row.editorAddress ?? null,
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
    range: "all_time",
    productionRange: "this_year",
    side: "all",
    agent: "",
    page: "1",
  });
  const [exporting, setExporting] = useState(false);
  const [downloadError, setDownloadError] = useState("");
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
  const endpoint = operations ? path : "/api/v1/portfolio/your-transactions";
  const view = useLiveData<View>(`${endpoint}?${params}`, undefined, true);
  const data = view.data;
  const rows = data?.rows ?? [];
  const heading = operations ? "Weatherly Operations" : "Your Transactions";
  const SectionTitle = operations ? "h2" : "h3";
  const [lastMetrics, setLastMetrics] = useState<{
    agent: string;
    period: string;
    metrics: View["metrics"];
  } | null>(null);
  useEffect(() => {
    if (data)
      setLastMetrics({
        agent: filter.agent,
        period: filter.productionRange,
        metrics: data.metrics,
      });
  }, [data, filter.agent, filter.productionRange]);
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

  async function downloadMatching() {
    setDownloadError("");
    setExporting(true);
    try {
      const exportParams = new URLSearchParams(params);
      exportParams.delete("page");
      exportParams.set("export", "1");
      const result = await api<Pick<View, "rows" | "total">>(
        `${endpoint}?${exportParams}`,
      );
      if (result.rows.length !== result.total)
        throw new Error("The complete export could not be loaded.");
      download(result.rows, operations);
    } catch {
      setDownloadError(
        "Could not download the matching transactions. Please try again.",
      );
    } finally {
      setExporting(false);
    }
  }

  const sameAgentMetrics =
    view.loading && !view.error && lastMetrics?.agent === filter.agent
      ? lastMetrics.metrics
      : undefined;
  const pipelineMetrics = data?.metrics ?? sameAgentMetrics;
  const productionMetrics =
    data?.metrics ??
    (lastMetrics?.period === filter.productionRange
      ? sameAgentMetrics
      : undefined);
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
            <button
              onClick={() => setEditor({ kind: "facts", row: null })}
              className={s.button}
            >
              + Add a row
            </button>
          ) : (
            <Link className={s.primary} href="/portal/intake">
              New transaction
            </Link>
          )}
        </div>
      </div>
      {operations && (
        <div className={s.viewAgent}>
          <label>
            View agent
            <select
              aria-describedby="operations-agent-help"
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
          <small id="operations-agent-help">
            Changes every section on this page.
          </small>
        </div>
      )}
      <section className={s.statsSection} aria-label="Current pipeline">
        <div className={s.sectionHeading}>
          <div className={s.headingWithNote}>
            <SectionTitle className={s.sectionTitle}>
              Current pipeline
            </SectionTitle>
            <small>As of today</small>
          </div>
        </div>
        <dl className={s.metrics}>
          <div>
            <dt>Under contract</dt>
            <dd>{pipelineMetrics?.active ?? "—"}</dd>
          </div>
          <div>
            <dt>Closing in the next 30 days</dt>
            <dd>{pipelineMetrics?.closingSoon ?? "—"}</dd>
          </div>
        </dl>
      </section>
      <section className={s.statsSection} aria-label="Production overview">
        <div className={s.sectionHeading}>
          <SectionTitle className={s.sectionTitle}>
            Production overview
          </SectionTitle>
          <select
            aria-label="Production overview date"
            value={filter.productionRange}
            onChange={(event) =>
              setFilter((current) => ({
                ...current,
                productionRange: event.target.value,
              }))
            }
          >
            {periods.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <dl className={s.metrics}>
          <div>
            <dt>Closed transactions</dt>
            <dd>{productionMetrics?.closed ?? "—"}</dd>
          </div>
          <div>
            <dt>Closed sales volume</dt>
            <dd>
              {productionMetrics ? formatCents(productionMetrics.volume) : "—"}
            </dd>
          </div>
        </dl>
      </section>
      <section className={s.history} aria-label="Transaction history">
        <div className={s.sectionHeading}>
          <SectionTitle className={s.sectionTitle}>
            Transaction history
          </SectionTitle>
          <button
            className={s.button}
            disabled={navigationPending || exporting || !data?.total}
            onClick={() => void downloadMatching()}
          >
            {exporting ? "Downloading…" : "Download (CSV)"}
          </button>
        </div>
        <div
          className={`${portalStyles.segmented} ${s.statusTabs}`}
          role="group"
          aria-label="Transaction status"
        >
          {historyStatuses.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter.status === value}
              onClick={() => apply({ status: value })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={s.filters}>
          <label>
            Search
            <input
              type="search"
              maxLength={200}
              placeholder={
                operations
                  ? "Address, client or agent"
                  : "Address or client name"
              }
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <label>
            Side
            <select
              value={filter.side}
              onChange={(event) => apply({ side: event.target.value })}
            >
              <option value="all">All sides</option>
              <option value="buyer">Buyer</option>
              <option value="seller">Seller</option>
            </select>
          </label>
          <label>
            Date
            <select
              value={filter.range}
              onChange={(event) => apply({ range: event.target.value })}
            >
              {periods.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {downloadError && <p role="alert">{downloadError}</p>}
        {error && <p role="alert">{error}</p>}
        {editor?.kind === "facts" && (
          <div className={s.editorType}>
            <ClosingFactsForm
              key={editor.row?.id ?? "new"}
              weatherly
              row={editor.row && editRow(editor.row)}
              agents={(data?.agents ?? []).map((agent) => ({
                ...agent,
                active: true,
              }))}
              done={done}
              cancel={() => setEditor(null)}
            />
          </div>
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
                  {[
                    ...(operations ? columns.operations : columns.agent),
                    operations ? "Actions" : "Open",
                  ].map((label) => (
                    <th key={label} scope="col">
                      {label === "Actions" ? (
                        <span className={s.visuallyHidden}>{label}</span>
                      ) : (
                        label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const property = (
                    <td data-label="Property">
                      {row.matterId ? (
                        <Link href={href(row)}>{propertyText(row)}</Link>
                      ) : (
                        propertyText(row)
                      )}
                    </td>
                  );
                  const clients = (
                    <td data-label="Clients">
                      {row.clients.join(" & ") || "—"}
                    </td>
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
                    </td>
                  );
                  const date = (
                    <td data-label="Close date">
                      <ClosingCell row={row} />
                    </td>
                  );
                  const amount =
                    row.status === "closed"
                      ? row.finalPrice
                      : row.contractPrice;
                  const price = (
                    <td data-label="Price">
                      {amount == null ? "—" : formatCents(amount)}
                      {previousPriceText(row, amount) && (
                        <small>{previousPriceText(row, amount)}</small>
                      )}
                    </td>
                  );
                  return (
                    <tr key={row.id}>
                      {operations ? (
                        <>
                          <td data-label="Agent">{row.agent || "—"}</td>
                          {property}
                          {clients}
                          {side}
                          {price}
                          {date}
                          {status}
                          <td data-label="Actions">
                            <div className={s.rowActions}>
                              <button
                                onClick={() =>
                                  setEditor({ kind: "facts", row })
                                }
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
                          </td>
                        </>
                      ) : (
                        <>
                          {property}
                          {clients}
                          {side}
                          {price}
                          {date}
                          {status}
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
        {!operations && (
          <p className={s.statisticsNote}>
            Production statistics reflect transactions coordinated through
            Weatherly Transaction Co.
          </p>
        )}
      </section>
    </section>
  );
}

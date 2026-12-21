"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ClosingCell,
  shortCivilDate,
} from "../../../../_components/TransactionOverview";
import { useLiveData } from "../../../../_components/useLiveData";
import { Pagination } from "./Pagination";
import { transactionLink, type ListPage, type Milestone } from "./model";
import s from "../../_components/workspace.module.css";
import p from "./portfolio.module.css";
import tableStyle from "../../../../_components/transaction-overview.module.css";

type Transaction = {
  id: string;
  propertyAddress: string;
  side: string;
  agentName: string | null;
  clients: string[];
  nextDeadline: Milestone | null;
  closing: string | null;
  scheduled: boolean;
  toSend: { count: number };
};

export function TransactionList() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  useEffect(() => {
    const delay = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 230);
    return () => clearTimeout(delay);
  }, [search]);
  const params = new URLSearchParams({ daily: "1", q, page: String(page) });
  const list = useLiveData<ListPage<Transaction> & { today: string }>(
    "/api/v1/portfolio/transactions?" + params,
    undefined,
    true,
  );
  return (
    <section className={tableStyle.overview} aria-label="Transactions">
      <div className={tableStyle.heading}>
        <h1>Transactions</h1>
        <Link className={tableStyle.primary} href="/workspace/new">
          New transaction
        </Link>
      </div>
      <input
        type="search"
        className={s.input}
        value={search}
        maxLength={200}
        onChange={(event) => setSearch(event.target.value)}
        aria-label="Search transactions"
        placeholder="Search by address, agent or client"
      />
      {list.error && <p role="alert">Could not load transactions.</p>}
      {list.loading && !list.data && <p role="status">Loading transactions…</p>}
      {list.data && (
        <div aria-label="Matching transactions">
          <p role="status" className={p.meta}>
            {list.data.total} active {list.data.total === 1 ? "file" : "files"}{" "}
            · sorted by next deadline · closed and terminated files are on{" "}
            <Link href="/workspace/weatherly-operations">
              Weatherly Operations
            </Link>
          </p>
          {list.data.items.length > 0 && (
            <div
              className={tableStyle.tableWrap}
              tabIndex={0}
              role="region"
              aria-label="Active files"
            >
              <table className={tableStyle.table}>
                <thead>
                  <tr>
                    {[
                      "Property",
                      "Agent",
                      "Side",
                      "To send",
                      "Next deadline",
                      "Closing",
                    ].map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((file) => {
                    const next = file.nextDeadline;
                    const days = next
                      ? (Date.parse(next.day) - Date.parse(list.data!.today)) /
                        86400000
                      : null;
                    return (
                      <tr key={file.id}>
                        <td data-label="Property">
                          <Link
                            className={p.propertyLink}
                            href={transactionLink(file.id)}
                          >
                            {file.propertyAddress}
                          </Link>
                          {file.clients.length > 0 && (
                            <small>{file.clients.join(" & ")}</small>
                          )}
                        </td>
                        <td data-label="Agent">{file.agentName || "—"}</td>
                        <td data-label="Side">
                          {file.side === "buyer" ? "Buyer" : "Seller"}
                        </td>
                        <td data-label="To send">
                          {file.toSend.count ? (
                            <Link
                              className={tableStyle.pill}
                              href={transactionLink(file.id, "emails")}
                            >
                              {file.toSend.count}{" "}
                              {file.toSend.count === 1 ? "email" : "emails"}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Next deadline">
                          {next && days !== null ? (
                            <>
                              <strong
                                className={
                                  days < 0 ? tableStyle.overdue : undefined
                                }
                              >
                                {days < 0 ? "Overdue · " : ""}
                                {next.label}
                              </strong>
                              <small>
                                Due {shortCivilDate(next.day)}
                                {days > 0 && days <= 7
                                  ? ` · in ${days} ${days === 1 ? "day" : "days"}`
                                  : ""}
                              </small>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Closing">
                          <ClosingCell
                            row={{
                              status: "under_contract",
                              contractCloseDate: file.closing,
                              actualCloseDate: null,
                              scheduled: file.scheduled,
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            data={list.data}
            change={setPage}
            disabled={list.loading}
          />
        </div>
      )}
    </section>
  );
}

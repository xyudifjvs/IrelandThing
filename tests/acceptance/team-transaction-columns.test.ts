import { describe, expect, it, vi } from "vitest";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import Link from "next/link";
import * as ui from "@weatherly/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { parseDocument } from "htmlparser2";
import { findAll, textContent } from "domutils";
import * as model from "../../apps/web/app/(workspace)/workspace/_features/hto-operations/model";
import type { HtoClosingRow } from "../../packages/matters/src/hto-operations/contracts";

const source = readFileSync(
  "apps/web/app/(workspace)/workspace/_features/hto-operations/ClosingTable.tsx",
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
});
const exports: Record<string, unknown> = {};
new Function("require", "exports", compiled.outputText)((name: string) => {
  if (name === "react") return React;
  if (name === "react/jsx-runtime") return jsxRuntime;
  if (name === "next/link") return { __esModule: true, default: Link };
  if (name === "@weatherly/ui") return ui;
  if (name === "./model") return model;
  if (name.endsWith(".module.css"))
    return {
      __esModule: true,
      default: new Proxy({}, { get: (_, key) => String(key) }),
    };
  throw new Error(`Unexpected team table dependency ${name}`);
}, exports);
const ClosingTable = exports.ClosingTable as React.ComponentType<any>;
const listing: HtoClosingRow = {
  id: "preview-listing",
  revision: 1,
  matterId: null,
  matterRevision: null,
  canonicalDateEditable: false,
  agentRosterId: "preview-agent",
  agentName: "Preview Agent",
  clients: [
    {
      firstName: "Preview",
      lastName: "Seller",
      email: "seller@example.test",
      phone: "555-0100",
    },
  ],
  propertyAddress: "57 Lincolnshire Rd",
  address: null,
  side: "seller",
  status: "active_listing",
  closeDate: null,
  checklistCloseDate: null,
  actualCloseDate: null,
  listedDate: "2026-12-01",
  purchasePriceCents: null,
  listPriceCents: 30_000_000,
  previousPriceCents: null,
  match: null,
};
const rows: HtoClosingRow[] = [
  listing,
  {
    ...listing,
    id: "preview-contract",
    matterId: "preview-file",
    matterRevision: 2,
    propertyAddress: "Preview Contract Lane",
    status: "under_contract",
    purchasePriceCents: 29_000_000,
    previousPriceCents: 30_000_000,
    checklistCloseDate: "2026-12-30",
    checklistCloseDateText: "on or before 12/30",
  },
  {
    ...listing,
    id: "preview-closed",
    matterId: "preview-closed-file",
    matterRevision: 3,
    propertyAddress: "Preview Closed Lane",
    status: "closed",
    purchasePriceCents: 28_000_000,
    previousPriceCents: 29_000_000,
    actualCloseDate: "2026-12-12",
  },
];
function render(readOnly: boolean) {
  return renderToStaticMarkup(
    React.createElement(ClosingTable, {
      rows,
      readOnly,
      selected: new Set(),
      toggleRow: vi.fn(),
      toggleAll: vi.fn(),
      edit: vi.fn(),
      editDate: vi.fn(),
      resolveMatch: vi.fn(),
      matching: false,
    }),
  );
}
function cells(html: string, readOnly: boolean) {
  const document = parseDocument(html);
  const body = findAll((el) => el.name === "tbody", document.children)[0];
  return findAll((el) => el.name === "tr", body.children).map((row) =>
    findAll((el) => el.name === "td", row.children)
      .slice(readOnly ? 0 : 1, readOnly ? 7 : 8)
      .map((cell) => textContent(cell).replace(/\s+/g, " ").trim()),
  );
}
describe("read-only Team transactions matches HTO Operations", () => {
  it("renders identical Agent, Clients, Property, Side, Close date, Price and Status values", () => {
    const team = cells(render(true), true),
      coordinator = cells(render(false), false);
    expect(team).toEqual(coordinator);
    expect(team[0][5]).toBe("$300,000 List");
    expect(team[1][5]).toContain("$290,000");
    expect(team[1][5]).toContain("was $300,000");
    expect(team[2][5]).toContain("$280,000");
    expect(team[2][5]).toContain("was $290,000");
    expect(team[1][6]).toContain("From your transaction file");
    expect(team[2][6]).toContain("From your transaction file");
  });
  it("keeps edit, close-out, matching and selection controls off the team table", () => {
    const html = render(true),
      document = parseDocument(html);
    expect(
      findAll(
        (el) => ["input", "button", "form"].includes(el.name),
        document.children,
      ),
    ).toHaveLength(0);
    expect(html).not.toContain("/workspace/transactions/");
    expect(render(false)).toContain("Select all displayed closing rows");
    expect(render(false)).toContain("Edit Preview Contract Lane");
  });
});

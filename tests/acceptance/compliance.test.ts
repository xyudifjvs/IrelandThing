import { describe, expect, it, vi } from "vitest";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import * as model from "../../packages/matters/src/compliance/model";
import * as data from "../../apps/web/app/(workspace)/workspace/_components/data";
import * as fileModel from "../../apps/web/app/(workspace)/workspace/_features/transaction-workspace/file-model";
let snapshot: model.ComplianceSnapshot;
function loadView(path: string): Record<string, React.ComponentType<any>> {
  const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const exports = {};
  new Function("require", "exports", compiled.outputText)((name: string) => {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name.endsWith(".module.css"))
      return {
        __esModule: true,
        default: new Proxy({}, { get: (_, key) => String(key) }),
      };
    if (name.endsWith("compliance/model")) return model;
    if (name.endsWith("/private-notes/LinkedTodo"))
      return { LinkedTodoTools: () => null };
    if (name === "./ComplianceEmailButton")
      return { ComplianceEmailButton: () => null };
    if (name === "./useCompliance")
      return {
        useCompliance: () => ({
          snapshot,
          loading: false,
          saving: false,
          error: "",
          save: vi.fn(),
          flush: vi.fn(),
          reload: vi.fn(),
        }),
      };
    if (name === "./file-model") return fileModel;
    if (name.endsWith("/_components/data")) return data;
    if (name === "./FileDetailsEditor")
      return { FileDetailsEditor: () => null };
    throw Error(`Unexpected Compliance view dependency ${name}`);
  }, exports);
  return exports;
}
const views = loadView(
  resolve(
    "apps/web/app/(workspace)/workspace/_features/compliance/FileCompliance.tsx",
  ),
);
const header = loadView(
  resolve(
    "apps/web/app/(workspace)/workspace/_features/transaction-workspace/FileHeader.tsx",
  ),
);
const render = (component: React.ComponentType<any>, props = {}) =>
  renderToStaticMarkup(React.createElement(component, props));
function blank(side: model.ComplianceSide = "buyer") {
  const folders = model.complianceFolders(side);
  return {
    matterId: "synthetic",
    side,
    revision: 0,
    editable: true,
    folders,
    preferences: model.compliancePreferences(folders),
  };
}
describe("new Compliance tab and header chip", () => {
  it("renders the correct fixed buyer/seller lists, counters, empty Addendums folder and no document-upload or Dotloop controls", () => {
    for (const side of ["buyer", "seller"] as const) {
      snapshot = blank(side);
      const html = render(views.FileCompliance, { matterId: "synthetic" });
      expect(html).toContain(
        side === "buyer" ? "0 of 42 done" : "0 of 49 done",
      );
      expect(html).toContain(
        side === "buyer"
          ? "Exclusive Buyer Representation Agreement"
          : "ERS Listing Agreement",
      );
      expect(html).toContain("Nothing added yet.");
      expect(html).toContain("+ Add addendum");
      expect(html).toContain("Only if needed");
      expect(html).toContain("Nobody right now.");
      expect(html).toContain("Hide completed");
      expect(html).toContain("Hide not needed");
      expect(html).toContain(
        "09 · Forms Library and 10 · Rejected Offers stay in Dotloop only.",
      );
      expect(html).not.toContain('type="file"');
      expect(html).not.toContain("Connect Dotloop");
      expect(html).not.toContain("People on this deal");
      expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    }
  });
  it("renders waiting documents under both signers and shows Closing once from the last review row", () => {
    snapshot = blank();
    const row = snapshot.folders[1].items.find(
      (r) => r.name === "HTO Team Disclosure (FE)",
    )!;
    Object.assign(row, {
      status: "waiting",
      signers: ["Listing Agent", "Seller"],
      otherSigner: "HOA",
    });
    const closing = snapshot.folders[6].items.filter((r) => r.review);
    Object.assign(closing[0], {
      status: "submitted",
      completedOn: "2026-12-01",
    });
    let html = render(views.ComplianceSummary, { snapshot });
    expect(html.match(/02 · HTO Team Disclosure \(FE\)/g)).toHaveLength(3);
    expect(html.match(/07 · Closing/g)).toHaveLength(1);
    expect(html).not.toContain("Submitted · Dec 1");
    Object.assign(closing[1], {
      status: "submitted",
      completedOn: "2026-12-02",
    });
    html = render(views.ComplianceSummary, { snapshot });
    expect(html).toContain("Submitted · Dec 2");
  });
  it("keeps status controls, blank note boxes and Done styling for each row, with Not needed excluded and hidden when requested", () => {
    snapshot = blank();
    Object.assign(snapshot.folders[0].items[0], {
      status: "done",
      completedOn: "2026-12-02",
    });
    snapshot.folders[0].items[1].status = "not_needed";
    let html = render(views.ComplianceTable, {
      snapshot,
      disabled: false,
      noteDisabled: false,
      preferenceDisabled: false,
      save: vi.fn(),
      flush: vi.fn(),
    });
    expect(html).toContain("Done · Dec 2");
    expect(html).toContain("notNeeded");
    expect(html).toContain('placeholder="Add a note"');
    snapshot.preferences.hideCompleted = true;
    snapshot.preferences.hideNotNeeded = true;
    html = render(views.ComplianceTable, {
      snapshot,
      disabled: false,
      noteDisabled: false,
      preferenceDisabled: false,
      save: vi.fn(),
      flush: vi.fn(),
    });
    expect(html).not.toContain('title="Consumer Guide"');
    expect(html).not.toContain(
      'title="Exclusive Buyer Representation Agreement"',
    );
  });
  it.each([
    ["essentials", "Contract to Close"],
    ["complete", "Contract to Close + Compliance"],
    ["", "Service not set"],
  ])(
    "reads the saved Weatherly service %s for its header chip",
    (packageCode, label) => {
      const html = render(header.FileHeader, {
        file: {
          id: "synthetic",
          side: "seller",
          stage: "under_contract",
          business: "weatherly",
          packageCode,
          propertyAddress: "121 Sample Lane",
          revision: 1,
        },
        canEdit: true,
        busy: false,
        act: vi.fn(),
      });
      expect(html).toContain(label);
      expect(html.indexOf("Weatherly TC")).toBeLessThan(html.indexOf(label));
      expect(html.indexOf(label)).toBeLessThan(html.indexOf("Change business"));
      if (!packageCode) {
        expect(html).toContain("serviceMissing");
        expect(html).toContain('aria-expanded="false"');
      }
    },
  );
  it("omits the service chip entirely on HTO files", () => {
    const html = render(header.FileHeader, {
      file: {
        id: "synthetic",
        business: "hto",
        packageCode: "hto_included",
        propertyAddress: "121 Sample Lane",
      },
      canEdit: true,
      busy: false,
      act: vi.fn(),
    });
    expect(html).toContain("Home Team Ohio");
    expect(html).not.toContain("Service not set");
    expect(html).not.toContain("Contract to Close");
    expect(html).not.toContain("data-service");
  });
});

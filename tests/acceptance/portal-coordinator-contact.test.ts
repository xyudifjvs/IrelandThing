import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import * as jsxRuntime from "react/jsx-runtime";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as portalModel from "../../apps/web/app/(portal)/portal/_views/portal-model";
const compiled = ts.transpileModule(
  readFileSync(
    "apps/web/app/(portal)/portal/_views/CoordinatorContact.tsx",
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  },
);
const views: {
  CoordinatorContact?: React.ComponentType<{ file: PortalFile }>;
} = {};
new Function("require", "exports", compiled.outputText)((name: string) => {
  if (name === "react/jsx-runtime") return jsxRuntime;
  if (name === "./portal-model") return portalModel;
  if (name.endsWith(".module.css"))
    return { __esModule: true, default: { panel: "panel" } };
  throw Error("Unexpected dependency " + name);
}, views);
const CoordinatorContact = views.CoordinatorContact!;
import type { PortalFile } from "../../apps/web/app/(portal)/portal/_views/portal-model";

it.each(["buyer", "seller"])(
  "displays the Weatherly email and matching mail link for older tags for a %s file",
  (side) => {
    const file = {
      business: "hto",
      side,
      coordinatorEmail: "ireland@weatherlytc.com",
    } as PortalFile;
    const html = renderToStaticMarkup(
      React.createElement(CoordinatorContact, { file }),
    );
    expect(html).toContain('href="mailto:ireland@weatherlytc.com"');
    expect(html).toContain(">ireland@weatherlytc.com</a>");
    expect(html).not.toContain("hometeamohio.com");
  },
);
it("uses the business contact returned to the client, rather than a personal profile address", () => {
  const file = {
    businessEmail: "office@hometeamohio.com",
    coordinatorEmail: "personal@example.test",
  } as PortalFile;
  const html = renderToStaticMarkup(
    React.createElement(CoordinatorContact, { file }),
  );
  expect(html).toContain('href="mailto:ireland@weatherlytc.com"');
  expect(html).not.toContain("personal@example.test");
});
it("keeps the Weatherly address for Weatherly files", () => {
  const file = {
    business: "weatherly",
    businessEmail: "ireland@weatherlytc.com",
  } as PortalFile;
  const html = renderToStaticMarkup(
    React.createElement(CoordinatorContact, { file }),
  );
  expect(html).toContain(">ireland@weatherlytc.com</a>");
});

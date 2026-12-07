import { complianceLists, type ComplianceSide } from "./complianceLists";
export { complianceLists, type ComplianceSide } from "./complianceLists";
export const complianceEmailStepKey = "compliance_email_agent_ready";
export type ComplianceEmailContext = { side: ComplianceSide; rowId: string };
export const signerChoices = [
  "Buyer",
  "Seller",
  "Listing Agent",
  "Buyer's Agent",
  "Katrina",
] as const;
export type ComplianceStatus =
  | "not_started"
  | "done"
  | "waiting"
  | "not_needed"
  | "waiting_agent"
  | "submitted";
export type ComplianceRowState = {
  status: ComplianceStatus;
  completedOn: string | null;
  signers: string[];
  otherSigner: string;
  note: string;
};
export type CustomComplianceItem = {
  id: string;
  folderId: string;
  name: string;
};
export type CompliancePreferences = {
  openFolders: string[];
  hideCompleted: boolean;
  hideNotNeeded: boolean;
};
export type ComplianceSideState = {
  rows: Record<string, ComplianceRowState>;
  customItems: CustomComplianceItem[];
  preferences?: Partial<CompliancePreferences>;
};
export type ComplianceState = Partial<
  Record<ComplianceSide, ComplianceSideState>
>;
export type ComplianceRow = ComplianceRowState & {
  id: string;
  name: string;
  review: boolean;
  custom: boolean;
  emailReviewId?: string;
};
export type ComplianceFolder = {
  id: string;
  name: string;
  description: string;
  items: ComplianceRow[];
};
export type ComplianceSnapshot = {
  matterId: string;
  side: ComplianceSide;
  revision: number;
  editable: boolean;
  folders: ComplianceFolder[];
  preferences: CompliancePreferences;
};
export type ComplianceOperation =
  | {
      type: "row";
      rowId: string;
      patch: Partial<Omit<ComplianceRowState, "completedOn">>;
    }
  | { type: "add"; folderId: string; name: string }
  | { type: "remove"; rowId: string }
  | { type: "preferences"; patch: Partial<CompliancePreferences> };
export const emptyComplianceRow = (): ComplianceRowState => ({
  status: "not_started",
  completedOn: null,
  signers: [],
  otherSigner: "",
  note: "",
});
export function complianceFolders(
  side: ComplianceSide,
  saved?: ComplianceSideState,
): ComplianceFolder[] {
  return complianceLists[side].map((folder) => ({
    ...folder,
    items: [
      ...folder.items.map((item) => ({
        ...emptyComplianceRow(),
        ...saved?.rows[item.id],
        ...item,
        status: item.review
          ? saved?.rows[item.id]?.status === "done"
            ? "submitted"
            : saved?.rows[item.id]?.status === "waiting"
              ? "waiting_agent"
              : saved?.rows[item.id]?.status || "not_started"
          : saved?.rows[item.id]?.status || "not_started",
        review: !!item.review,
        custom: false,
      })),
      ...(saved?.customItems ?? [])
        .filter((item) => item.folderId === folder.id)
        .map((item) => ({
          ...emptyComplianceRow(),
          ...saved?.rows[item.id],
          id: item.id,
          name: item.name,
          review: false,
          custom: true,
        })),
    ],
  }));
}
export function complianceComplete(row: Pick<ComplianceRow, "status">) {
  return row.status === "done" || row.status === "submitted";
}
export function complianceCounts(rows: ComplianceRow[]) {
  const needed = rows.filter((row) => row.status !== "not_needed");
  return {
    total: needed.length,
    done: needed.filter(complianceComplete).length,
    waiting: needed.filter((row) => row.status === "waiting").length,
    waitingAgent: needed.filter((row) => row.status === "waiting_agent").length,
  };
}
export function terminationUsed(folder: ComplianceFolder) {
  return folder.items.some(
    (row) =>
      row.custom ||
      row.status !== "not_started" ||
      row.note.trim() ||
      row.signers.length ||
      row.otherSigner.trim(),
  );
}
export function compliancePreferences(
  folders: ComplianceFolder[],
  saved?: Partial<CompliancePreferences>,
): CompliancePreferences {
  const first = folders.find(
    (folder) =>
      (folder.id !== "08" || terminationUsed(folder)) &&
      folder.items.some(
        (row) => !complianceComplete(row) && row.status !== "not_needed",
      ),
  );
  return {
    openFolders: saved?.openFolders ?? (first ? [first.id] : []),
    hideCompleted: saved?.hideCompleted ?? false,
    hideNotNeeded: saved?.hideNotNeeded ?? false,
  };
}
export function waitingSigners(row: ComplianceRow) {
  return [...new Set([...row.signers, row.otherSigner.trim()].filter(Boolean))];
}
export function signatureGroups(folders: ComplianceFolder[]) {
  const groups = new Map<string, { folderId: string; row: ComplianceRow }[]>();
  for (const folder of folders)
    for (const row of folder.items)
      if (row.status === "waiting") {
        const people = waitingSigners(row);
        for (const name of people.length ? people : ["Person not specified"])
          groups.set(name, [
            ...(groups.get(name) ?? []),
            { folderId: folder.id, row },
          ]);
      }
  return [...groups].map(([person, items]) => ({ person, items }));
}
export function reviewSubmissions(folders: ComplianceFolder[]) {
  return folders.flatMap((folder) => {
    const reviews = folder.items.filter((item) => item.review),
      needed = reviews.filter((r) => r.status !== "not_needed");
    const original = reviews.at(-1);
    const status: ComplianceStatus = !needed.length
      ? "not_needed"
      : needed.some((r) => r.status === "waiting_agent")
        ? "waiting_agent"
        : needed.every((r) => r.status === "submitted")
          ? "submitted"
          : "not_started";
    const row = original
      ? {
          ...original,
          status,
          completedOn:
            status === "submitted"
              ? needed
                  .map((r) => r.completedOn)
                  .filter((d): d is string => !!d)
                  .sort()
                  .at(-1) || null
              : null,
        }
      : null;
    return row ? [{ folderId: folder.id, folderName: folder.name, row }] : [];
  });
}
export function complianceDate(value: string | null) {
  return value
    ? new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(new Date(value + "T12:00:00Z"))
    : "";
}
export function complianceStatusText(row: ComplianceRow) {
  if (row.status === "submitted")
    return row.completedOn
      ? `Submitted · ${complianceDate(row.completedOn)}`
      : "Submitted";
  if (row.status === "waiting_agent") return "Waiting on agent to submit";
  if (row.status === "done") return `Done · ${complianceDate(row.completedOn)}`;
  if (row.status === "not_needed") return "Not needed";
  if (row.status === "waiting")
    return waitingSigners(row).length
      ? `Waiting on ${waitingSigners(row).join(", ")}`
      : "Waiting on signatures";
  return row.review || row.emailReviewId ? "Not started" : "Set status ▾";
}

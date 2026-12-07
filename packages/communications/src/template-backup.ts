import { createHash } from "node:crypto";
import { prisma } from "@weatherly/db";
import {
  assertCoordinator,
  HttpError,
  type Principal,
} from "@weatherly/platform";
import type { Router } from "express";
import { asyncHandler, principal } from "@weatherly/platform";
const backupId = "buyer-seller-groups-v1";
type SavedTemplate = {
  id: string;
  side: string;
  serviceGroup?: string | null;
  active: boolean;
  [key: string]: unknown;
};
function canonical(v: unknown): string {
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object")
    return (
      "{" +
      Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => JSON.stringify(k) + ":" + canonical(x))
        .join(",") +
      "}"
    );
  return JSON.stringify(v);
}
function digest(v: unknown) {
  return createHash("sha256").update(canonical(v)).digest("hex");
}
function counts(rows: SavedTemplate[]) {
  const groups: Record<string, number> = {
    buyer_ctc: 0,
    buyer_compliance: 0,
    seller_ctc: 0,
    seller_compliance: 0,
    unassigned: 0,
  };
  const active = rows.filter((r) => r.active);
  for (const r of active) {
    const k = r.serviceGroup || "unassigned";
    groups[k] = (groups[k] || 0) + 1;
  }
  return {
    totalRows: rows.length,
    activeTotal: active.length,
    before: groups,
    after: {
      buyer: active.filter((r) => ["buyer", "both"].includes(r.side)).length,
      seller: active.filter((r) => ["seller", "both"].includes(r.side)).length,
      shared: active.filter((r) => r.side === "both").length,
    },
  };
}
export async function templateBackupInfo() {
  const saved = await prisma.templateGroupBackup.findUnique({
    where: { id: backupId },
  });
  if (!saved) return null;
  const rows = (JSON.parse(saved.content) as { templates: SavedTemplate[] })
    .templates;
  const current = await prisma.communicationTemplate.findMany({
    orderBy: { id: "asc" },
  });
  return {
    filename: saved.filename,
    createdAt: saved.createdAt,
    sha256: createHash("sha256").update(saved.content).digest("hex"),
    ...counts(rows),
    current: counts(current),
    allOriginalIdsRetained: rows.every((r) =>
      current.some((t) => t.id === r.id),
    ),
    templateRecordsUnchanged: digest(rows) === digest(current),
    downloadUrl: "/api/v1/communications/template-group-backup/download",
  };
}
export async function reportTemplateBackup() {
  const info = await templateBackupInfo();
  if (info)
    console.info(JSON.stringify({ event: "template_group_backup", ...info }));
}
export function registerTemplateBackupRoutes(r: Router) {
  r.get(
    "/template-group-backup",
    asyncHandler(async (req, res) => {
      assertCoordinator(principal(req));
      res
        .set("Cache-Control", "private, no-store")
        .json(await templateBackupInfo());
    }),
  );
  r.get(
    "/template-group-backup/download",
    asyncHandler(async (req, res) => {
      assertCoordinator(principal(req));
      const saved = await prisma.templateGroupBackup.findUnique({
        where: { id: backupId },
      });
      if (!saved)
        throw new HttpError(
          404,
          "BACKUP_NOT_FOUND",
          "Template backup is unavailable.",
        );
      res
        .set({
          "Cache-Control": "private, no-store",
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${saved.filename}"`,
        })
        .send(saved.content);
    }),
  );
}

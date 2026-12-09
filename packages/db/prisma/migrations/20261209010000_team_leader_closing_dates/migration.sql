ALTER TABLE "RosterAgent" ADD COLUMN "teamLeaderView" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Matter" ADD COLUMN "actualClosingDate" TEXT;
ALTER TABLE "HtoClosing" ADD COLUMN "manualContractClosingDate" TEXT;
-- Preserve existing expected dates separately from dates of successful closings.
UPDATE "HtoClosing" SET "manualContractClosingDate" = "manualCloseDate", "manualCloseDate" = NULL
WHERE "matterId" IS NULL AND "manualStatus" IS DISTINCT FROM 'closed';
-- Existing completed Closing steps remain the source of historical actual dates.
UPDATE "Matter" m SET "actualClosingDate" = t."actualDate" FROM "Task" t
WHERE t."matterId" = m.id AND t."stepKey" = 'closing' AND m.stage = 'closed'
  AND t.status <> 'not_applicable' AND t."actualDate" IS NOT NULL;

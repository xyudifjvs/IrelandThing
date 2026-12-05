ALTER TABLE "RosterAgent" ADD COLUMN "team" TEXT, ADD COLUMN "officeAddress" TEXT;

-- Recover optional details already collected on inquiries, without changing saved
-- identity/contact data or replacing anything with blank input.
UPDATE "RosterAgent" r SET
  "team" = (SELECT NULLIF(BTRIM(i.payload->>'team'), '') FROM "Inquiry" i
    WHERE (i."rosterAgentId" = r.id OR LOWER(BTRIM(i.email)) = r."normalizedEmail")
      AND NULLIF(BTRIM(i.payload->>'team'), '') IS NOT NULL
    ORDER BY i."createdAt" DESC, i.id DESC LIMIT 1),
  "officeAddress" = (SELECT NULLIF(BTRIM(i.payload->>'officeAddress'), '') FROM "Inquiry" i
    WHERE (i."rosterAgentId" = r.id OR LOWER(BTRIM(i.email)) = r."normalizedEmail")
      AND NULLIF(BTRIM(i.payload->>'officeAddress'), '') IS NOT NULL
    ORDER BY i."createdAt" DESC, i.id DESC LIMIT 1);

CREATE TABLE "RosterAgentNote" (
  "id" TEXT NOT NULL,
  "rosterAgentId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RosterAgentNote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RosterAgentNote_rosterAgentId_fkey" FOREIGN KEY ("rosterAgentId") REFERENCES "RosterAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "RosterAgentNote_rosterAgentId_authorId_createdAt_idx" ON "RosterAgentNote"("rosterAgentId", "authorId", "createdAt");

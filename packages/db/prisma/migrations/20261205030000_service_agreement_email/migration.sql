ALTER TABLE "MergeFieldSettings" ADD COLUMN "serviceAgreementLink" TEXT NOT NULL DEFAULT '';
CREATE TABLE "ServiceAgreementEmail" (
  "inquiryId" TEXT NOT NULL,
  "ownerId" TEXT,
  "state" TEXT NOT NULL DEFAULT 'waiting',
  "queuedAt" TIMESTAMP(3), "attemptedAt" TIMESTAMP(3), "acceptedAt" TIMESTAMP(3),
  "providerMessageId" TEXT, "encryptedSnapshot" TEXT, "errorCode" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ServiceAgreementEmail_pkey" PRIMARY KEY ("inquiryId"),
  CONSTRAINT "ServiceAgreementEmail_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "Inquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ServiceAgreementEmail_ownerId_state_createdAt_idx" ON "ServiceAgreementEmail"("ownerId", "state", "createdAt");
-- Preserve pending historical requests without enqueueing or sending anything.
INSERT INTO "ServiceAgreementEmail" ("inquiryId", "ownerId", "state", "updatedAt")
SELECT i.id, (SELECT id FROM "User" WHERE LOWER(email)='ireland@weatherlytc.com' AND role='coordinator' LIMIT 1),
  CASE WHEN r.business='hto' THEN 'not_required' ELSE 'waiting' END, CURRENT_TIMESTAMP
FROM "Inquiry" i LEFT JOIN "RosterAgent" r ON r.id=i."rosterAgentId"
WHERE i.payload->>'requestType'='service_agreement' AND i.status IN ('new','contacted','meeting_requested','meeting_confirmed') AND r."archivedAt" IS NULL;

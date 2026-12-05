ALTER TABLE "MergeFieldSettings"
  ADD COLUMN "signatureMode" TEXT NOT NULL DEFAULT 'editor',
  ADD COLUMN "htoSignature" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "htoSignatureFormat" TEXT NOT NULL DEFAULT 'plain',
  ADD COLUMN "htoSignatureMode" TEXT NOT NULL DEFAULT 'editor';

CREATE TABLE "MergeFieldSignatureBackup" (
  "ownerId" TEXT NOT NULL,
  "business" TEXT NOT NULL,
  "signature" TEXT NOT NULL,
  "signatureFormat" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MergeFieldSignatureBackup_pkey" PRIMARY KEY ("ownerId", "business")
);
-- Preserve every previous shared signature. HTO keeps its existing wording until
-- its coordinator chooses a separate signature. No templates or mail jobs change.
INSERT INTO "MergeFieldSignatureBackup" ("ownerId", "business", "signature", "signatureFormat")
SELECT "ownerId", 'weatherly', "signature", "signatureFormat" FROM "MergeFieldSettings";
UPDATE "MergeFieldSettings" SET "htoSignature" = "signature", "htoSignatureFormat" = "signatureFormat";


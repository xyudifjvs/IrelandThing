CREATE TABLE "ServiceSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "offerClosingGifts" BOOLEAN NOT NULL DEFAULT false,
  "weatherlyBusinessEmail" TEXT NOT NULL DEFAULT 'ireland@weatherlytc.com',
  "htoBusinessEmail" TEXT NOT NULL DEFAULT 'office@hometeamohio.com',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ServiceSettings_pkey" PRIMARY KEY ("id")
);
INSERT INTO "ServiceSettings" ("id", "updatedAt") VALUES ('default', CURRENT_TIMESTAMP);

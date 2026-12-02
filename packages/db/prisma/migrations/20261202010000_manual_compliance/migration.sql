CREATE TABLE "MatterCompliance" (
  "matterId" TEXT NOT NULL,
  "state" JSONB NOT NULL DEFAULT '{}',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MatterCompliance_pkey" PRIMARY KEY ("matterId"),
  CONSTRAINT "MatterCompliance_matterId_fkey" FOREIGN KEY ("matterId") REFERENCES "Matter"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

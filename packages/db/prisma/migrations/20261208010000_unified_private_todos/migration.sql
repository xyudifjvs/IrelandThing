-- Additive only: preserve all existing text, completion dates and revisions.
ALTER TABLE "PrivateTodo" ADD COLUMN "dueDate" TEXT,
 ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "linkKind" TEXT,
 ADD COLUMN "linkId" TEXT,
 ADD COLUMN "linkSide" TEXT;
CREATE INDEX "PrivateTodo_ownerId_completedAt_pinned_dueDate_idx" ON "PrivateTodo"("ownerId","completedAt","pinned","dueDate");

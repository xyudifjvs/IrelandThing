ALTER TABLE "CommunicationTemplate" ADD COLUMN "sendFromBusiness" TEXT, ADD COLUMN "defaultTo" JSONB NOT NULL DEFAULT '[]';
CREATE TABLE "RecurringTodo" (
 "id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL, "name" TEXT NOT NULL, "weekday" INTEGER NOT NULL,
 "localTime" TEXT NOT NULL, "templateId" TEXT, "enabled" BOOLEAN NOT NULL DEFAULT true,
 "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "startWeek" TEXT NOT NULL, "lastWeek" TEXT,
 "pendingWeekday" INTEGER, "pendingTime" TEXT, "effectiveWeek" TEXT, "revision" INTEGER NOT NULL DEFAULT 1,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE INDEX "RecurringTodo_ownerId_enabled_idx" ON "RecurringTodo"("ownerId", "enabled");
ALTER TABLE "PrivateTodo" ADD COLUMN "recurringId" TEXT, ADD COLUMN "occurrenceWeek" TEXT, ADD COLUMN "generalTemplateId" TEXT, ADD COLUMN "recurringDueAt" TIMESTAMPTZ(3);
ALTER TABLE "PrivateTodo" ADD CONSTRAINT "PrivateTodo_recurringId_fkey" FOREIGN KEY ("recurringId") REFERENCES "RecurringTodo"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "PrivateTodo_recurringId_occurrenceWeek_key" ON "PrivateTodo"("recurringId", "occurrenceWeek");
CREATE TABLE "GeneralEmail" (
 "id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL, "sendFromBusiness" TEXT NOT NULL,
 "to" JSONB NOT NULL, "cc" JSONB NOT NULL DEFAULT '[]', "subject" TEXT NOT NULL, "body" TEXT NOT NULL,
 "previewHtml" TEXT NOT NULL, "previewFingerprint" TEXT NOT NULL, "source" JSONB NOT NULL DEFAULT '{}', "templateId" TEXT, "todoId" TEXT,
 "status" TEXT NOT NULL DEFAULT 'draft', "revision" INTEGER NOT NULL DEFAULT 1, "approvedAt" TIMESTAMP(3),
 "sentAt" TIMESTAMP(3), "providerMessageId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE UNIQUE INDEX "GeneralEmail_providerMessageId_key" ON "GeneralEmail"("providerMessageId");
CREATE INDEX "GeneralEmail_ownerId_createdAt_idx" ON "GeneralEmail"("ownerId", "createdAt");

-- Existing links and their secrets remain intact. Lifecycle expiry is computed
-- from the file; only deliberate coordinator renewals need new stored state.
ALTER TABLE "ChecklistShare" ADD COLUMN "renewedUntil" TIMESTAMP(3),
ADD COLUMN "renewedFor" TEXT;

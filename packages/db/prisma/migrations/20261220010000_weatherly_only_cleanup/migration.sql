-- One-time cleanup of the owner-approved records. The exact test file ID
-- is the anchor, so fresh installations and other environments are unaffected.
-- The fingerprints below match the nine approved roster emails and six
-- approved manual addresses without storing their plaintext in migration history.
DO $cleanup$
DECLARE
  target_file CONSTANT text := 'cmxowuqm1000p02nxxfr1x040';
  roster_ids text[];
  manual_ids text[];
  affected integer;
  distinct_matches integer;
  owner_id text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Matter" WHERE id = target_file) THEN
    RETURN;
  END IF;

  -- Lock the target relations so the preflight stays valid until commit.
  LOCK TABLE "Matter", "RosterAgent", "HtoClosing", "User", "Invitation",
    "Agreement", "Inquiry", "SchedulingBooking", "PaymentOrder",
    "GiftOrder", "EmailThread", "EmailDraft", "Document", "DocumentVersion"
    IN SHARE ROW EXCLUSIVE MODE;

  SELECT id INTO STRICT owner_id FROM "User"
    WHERE lower(email) = 'ireland@weatherlytc.com' AND role = 'coordinator';

  IF NOT EXISTS (
    SELECT 1 FROM "Matter" m
    LEFT JOIN "RosterAgent" a ON a.id = m."agentRosterId"
    LEFT JOIN "User" u ON u.id = m."agentId"
    WHERE m.id = target_file AND m.business = 'hto' AND m.stage = 'terminated'
      AND lower(m."propertyAddress") LIKE '123 main street%43212%'
      AND coalesce(a.name, u.name) = 'Preview Agent'
  ) OR NOT EXISTS (SELECT 1 FROM "Matter" WHERE business = 'weatherly'
    AND lower("propertyAddress") LIKE '103 preswicke%')
  OR NOT EXISTS (SELECT 1 FROM "Matter" WHERE business = 'weatherly'
    AND lower("propertyAddress") LIKE '190 glenkirk%') THEN
    RAISE EXCEPTION 'Weatherly cleanup: transaction identity or protected files changed';
  END IF;

  SELECT array_agg(id), count(DISTINCT lower(trim(email)))
    INTO roster_ids, distinct_matches FROM "RosterAgent"
    WHERE business = 'hto' AND "archivedAt" IS NULL AND "userId" IS NULL
      AND md5(lower(trim(email))) IN (
      'e56cc544e014ba128cd3a9ee8f2e6e0a',
      '1e6b089104de153ed9ed4c7cca6e47f5',
      '2bffb496eddbaa17fba2333373bc6335',
      '53d32a373c5eec70b4c844faaf94bf65',
      '0c8a74a4ccef2cb0366e5da5127cca66',
      '1d485a51720affffa716dcab19fe6233',
      '6f5f7bc41e4197f538a0ca81ad694471',
      '060f3582e6cf3bd801d6c2a186432f76',
      '2903a7973c15b626579292c325a6f0aa'
    );
  IF coalesce(cardinality(roster_ids), 0) <> 9 OR distinct_matches <> 9
    OR EXISTS (SELECT 1 FROM "User" u JOIN "RosterAgent" a
      ON lower(u.email) = lower(a.email) WHERE a.id = ANY(roster_ids))
    OR EXISTS (SELECT 1 FROM "Matter" WHERE "agentRosterId" = ANY(roster_ids))
    OR EXISTS (SELECT 1 FROM "Agreement" WHERE "rosterAgentId" = ANY(roster_ids))
    OR EXISTS (SELECT 1 FROM "Inquiry" WHERE "rosterAgentId" = ANY(roster_ids))
    OR EXISTS (SELECT 1 FROM "SchedulingBooking" WHERE "rosterAgentId" = ANY(roster_ids))
    OR EXISTS (SELECT 1 FROM "Invitation" WHERE "rosterAgentId" = ANY(roster_ids)
      AND ("acceptedAt" IS NOT NULL OR "matterId" IS NOT NULL)) THEN
    RAISE EXCEPTION 'Weatherly cleanup: roster count, account, or dependent record changed';
  END IF;

  SELECT array_agg(id), count(DISTINCT lower(trim("manualPropertyAddress")))
    INTO manual_ids, distinct_matches FROM "HtoClosing"
    WHERE "matterId" IS NULL AND md5(lower(trim("manualPropertyAddress"))) IN (
      '7a6a3a06796a802ef01a2ad3cec3515e',
      'c5d891172c566e9c9f00cf0b170b209e',
      '6a91f08afcfc393955669ae35aff0f9a',
      '3ae55613d14bf6a8acd63ac5e399a59e',
      '03c9bb555bbdaa6ac038778502360779',
      '4b0617cc65296c38d9b436a18620bb7c'
    );
  IF coalesce(cardinality(manual_ids), 0) <> 6 OR distinct_matches <> 6
    OR EXISTS (SELECT 1 FROM "HtoClosing" WHERE "manualAgentRosterId" = ANY(roster_ids)
      AND id <> ALL(manual_ids) AND "matterId" IS DISTINCT FROM target_file)
    OR (SELECT count(*) FROM "HtoClosing" WHERE "matterId" = target_file) <> 1 THEN
    RAISE EXCEPTION 'Weatherly cleanup: Operations row identity or association changed';
  END IF;

  -- This named test file must not have billing or mail history. If production
  -- differs from the inspected file, stop instead of removing extra records.
  IF EXISTS (SELECT 1 FROM "PaymentOrder" WHERE "matterId" = target_file)
    OR EXISTS (SELECT 1 FROM "GiftOrder" WHERE "matterId" = target_file)
    OR EXISTS (SELECT 1 FROM "EmailThread" WHERE "matterId" = target_file)
    OR EXISTS (SELECT 1 FROM "EmailDraft" WHERE "matterId" = target_file)
    OR EXISTS (
      SELECT 1 FROM "Document" d JOIN "IntakeSubmission" i
        ON i.id = d."intakeSubmissionId"
      WHERE d."matterId" = target_file AND i."matterId" <> target_file
    ) THEN
    RAISE EXCEPTION 'Weatherly cleanup: test file has unexpected billing, mail, or related documents';
  END IF;

  -- Same document cleanup jobs as coordinator file deletion. Only versions
  -- attached to this exact file are eligible, and the worker rechecks references.
  INSERT INTO "OutboxJob" (id, topic, payload, "idempotencyKey", "updatedAt")
  SELECT 'weatherly-cleanup:' || v.id, 'document.delete_blob',
    jsonb_build_object('objectKey', v."objectKey"),
    'document.delete_blob:' || v.id, now()
  FROM "DocumentVersion" v JOIN "Document" d ON d.id = v."documentId"
  WHERE d."matterId" = target_file
  ON CONFLICT ("idempotencyKey") DO NOTHING;

  -- Retain the historical intake receipt, using normal file-deletion visibility.
  UPDATE "IntakeSubmission"
    SET "processedById" = CASE WHEN "processedAt" IS NULL THEN owner_id ELSE "processedById" END,
        "processedAt" = coalesce("processedAt", now()),
        "deletedAt" = coalesce("deletedAt", now()),
        "deletedById" = coalesce("deletedById", owner_id)
    WHERE "matterId" = target_file;
  UPDATE "IntakeDraft" SET "submittedMatterId" = NULL WHERE "submittedMatterId" = target_file;
  DELETE FROM "CreationExtraction" e USING "CreationReview" r
    WHERE e."reviewId" = r.id AND (r."confirmedMatterId" = target_file OR r."intakeId" IN (
      SELECT id FROM "IntakeSubmission" WHERE "matterId" = target_file
    ));
  UPDATE "CreationReview"
    SET payload = '{"facts":{},"people":[],"dates":[]}', "sourceRefs" = '[]',
      revision = revision + 1, "extractionGeneration" = "extractionGeneration" + 1
    WHERE "confirmedMatterId" = target_file OR "intakeId" IN (
      SELECT id FROM "IntakeSubmission" WHERE "matterId" = target_file
    );

  DELETE FROM "HtoClosing" WHERE id = ANY(manual_ids) OR "matterId" = target_file;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 7 THEN
    RAISE EXCEPTION 'Weatherly cleanup: expected seven Operations deletions';
  END IF;
  DELETE FROM "Matter" WHERE id = target_file;
  DELETE FROM "RosterAgent" WHERE id = ANY(roster_ids);
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 9 THEN
    RAISE EXCEPTION 'Weatherly cleanup: expected nine roster deletions';
  END IF;

  INSERT INTO "AuditEvent" (id, "actorId", action, "entityType", "entityId", "matterId", details)
  VALUES ('weatherly-only-cleanup', owner_id, 'matter.deleted', 'Matter', target_file, target_file,
    jsonb_build_object('previousStage', 'terminated', 'manualOperationsRows', 6, 'rosterEntries', 9));
END
$cleanup$;

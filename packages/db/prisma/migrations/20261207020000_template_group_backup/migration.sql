-- Save the complete pre-regrouping file before the new side-based views deploy.
-- No template row is updated, deleted, duplicated, reordered or reseeded.
CREATE TABLE "TemplateGroupBackup" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "filename" TEXT NOT NULL,
 "content" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "TemplateGroupBackup" ("id","filename","content")
SELECT 'buyer-seller-groups-v1','weatherly-email-templates-before-buyer-seller-2026-12-07.json',
 jsonb_build_object('format','weatherly-template-backup','version',1,'capturedAt',CURRENT_TIMESTAMP,
 'templates',COALESCE((SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('createdAt',to_char(t."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY t.id) FROM "CommunicationTemplate" t),'[]'::jsonb))::text;

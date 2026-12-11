BEGIN;

-- Existing installs already have ticket types, each with its own copy of every status
-- and field. HiFox keeps those in one organization-wide pool, so seed the pool from
-- what is in use and bind each type to the rows it already showed. New installs have
-- no ticket types yet, so this copies nothing there.

INSERT INTO "task_statuses" (
  "id", "organizationId", "name", "description", "color", "category", "position",
  "isDefault", "createdAt", "updatedAt"
)
SELECT
  md5('status:' || sp."organizationId" || ':' || lower(stage->>'name')),
  sp."organizationId",
  stage->>'name',
  '',
  '#e2e2e2',
  COALESCE(stage->>'category', 'backlog'),
  COALESCE((stage->>'position')::int, 0),
  FALSE,
  now(),
  now()
FROM "ticket_workflows" w
JOIN "spaces" sp ON sp."id" = w."spaceId"
CROSS JOIN LATERAL jsonb_array_elements(w."stages"::jsonb) AS stage(value)
WHERE NOT EXISTS (
  SELECT 1 FROM "task_statuses" t
  WHERE t."organizationId" = sp."organizationId"
    AND lower(t."name") = lower(stage->>'name')
    AND t."archivedAt" IS NULL
)
GROUP BY sp."organizationId", stage.value;

INSERT INTO "task_status_types" ("organizationId", "statusId", "taskTypeId", "position", "createdAt")
SELECT
  sp."organizationId",
  t."id",
  w."id",
  COALESCE((stage->>'position')::int, 0),
  now()
FROM "ticket_workflows" w
JOIN "spaces" sp ON sp."id" = w."spaceId"
CROSS JOIN LATERAL jsonb_array_elements(w."stages"::jsonb) AS stage(value)
JOIN "task_statuses" t
  ON t."organizationId" = sp."organizationId"
 AND lower(t."name") = lower(stage->>'name')
 AND t."archivedAt" IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO "custom_fields" (
  "id", "organizationId", "key", "name", "description", "kind", "options", "required",
  "defaultValue", "position", "createdAt", "updatedAt"
)
SELECT
  md5('field:' || sp."organizationId" || ':' || (field->>'key')),
  sp."organizationId",
  field->>'key',
  field->>'name',
  '',
  field->>'kind',
  field->'options',
  COALESCE((field->>'required')::boolean, FALSE),
  field->'defaultValue',
  COALESCE((field->>'position')::int, 0),
  now(),
  now()
FROM "ticket_workflows" w
JOIN "spaces" sp ON sp."id" = w."spaceId"
CROSS JOIN LATERAL jsonb_array_elements(w."fields"::jsonb) AS field(value)
WHERE field->>'key' IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO "custom_field_types" ("organizationId", "fieldId", "taskTypeId", "required", "position", "showInTableByDefault", "createdAt")
SELECT
  sp."organizationId",
  f."id",
  w."id",
  COALESCE((field->>'required')::boolean, FALSE),
  COALESCE((field->>'position')::int, 0),
  FALSE,
  now()
FROM "ticket_workflows" w
JOIN "spaces" sp ON sp."id" = w."spaceId"
CROSS JOIN LATERAL jsonb_array_elements(w."fields"::jsonb) AS field(value)
JOIN "custom_fields" f
  ON f."organizationId" = sp."organizationId" AND f."key" = field->>'key' AND f."archivedAt" IS NULL
ON CONFLICT DO NOTHING;

COMMIT;

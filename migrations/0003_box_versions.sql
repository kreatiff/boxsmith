CREATE TABLE IF NOT EXISTS "box_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects" ("id") ON DELETE CASCADE,
  "box_id" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('auto', 'named', 'restore')),
  "label" text CHECK (length("label") <= 80),
  "params" text NOT NULL CHECK (json_valid("params") AND json_type("params") = 'object' AND length(CAST("params" AS BLOB)) < 32768),
  "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS "box_versions_box_idx" ON "box_versions" ("project_id", "box_id", "created_at" DESC);

-- Better Auth core tables (SQLite / Cloudflare D1)
CREATE TABLE IF NOT EXISTS "user" (
  "id" text NOT NULL PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "emailVerified" integer NOT NULL,
  "image" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text NOT NULL PRIMARY KEY,
  "expiresAt" date NOT NULL,
  "token" text NOT NULL UNIQUE,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "account" (
  "id" text NOT NULL PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "verification" (
  "id" text NOT NULL PRIMARY KEY,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" date NOT NULL,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);

CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");
CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId");
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");

-- Boxsmith projects
CREATE TABLE IF NOT EXISTS "projects" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "name" text NOT NULL DEFAULT 'Untitled project' CHECK (length("name") BETWEEN 1 AND 120),
  "doc" text NOT NULL CHECK (
    json_valid("doc")
    AND json_type("doc") = 'object'
    AND json_type("doc", '$.boxes') = 'array'
    AND length(CAST("doc" AS BLOB)) < 262144
  ),
  "box_count" integer GENERATED ALWAYS AS (
    CASE WHEN json_type("doc", '$.boxes') = 'array'
    THEN json_array_length("doc", '$.boxes') ELSE 0 END
  ) STORED,
  "revision" integer NOT NULL DEFAULT 1,
  "share_id" text UNIQUE,
  "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  "updated_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS "projects_owner_updated_idx" ON "projects" ("owner_id", "updated_at" DESC);

CREATE TRIGGER IF NOT EXISTS "projects_limit"
BEFORE INSERT ON "projects"
FOR EACH ROW
WHEN (SELECT count(*) FROM "projects" WHERE "owner_id" = NEW."owner_id") >= 500
BEGIN
  SELECT RAISE(ABORT, 'You have reached the limit of 500 projects');
END;

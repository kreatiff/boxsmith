-- Better Auth rate limiter storage (`rateLimit.storage: 'database'`), one row per client IP + path.
-- Columns and types match Better Auth 1.7's own schema (getAuthTables / getMigrations for SQLite):
-- "key" is "<ip>|<path>", "count" the requests in the current window, "lastRequest" a Unix time in milliseconds.
CREATE TABLE IF NOT EXISTS "rateLimit" (
  "id" text NOT NULL PRIMARY KEY,
  "key" text NOT NULL UNIQUE,
  "count" integer NOT NULL,
  "lastRequest" bigint NOT NULL
);

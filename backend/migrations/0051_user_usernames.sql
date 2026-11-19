-- 2026-11-19: global usernames for local account login (ADR-043 amendment).
-- A username is an optional, globally unique, lowercase login identifier.
-- Existing accounts with an email get a deterministic derived username; users
-- without an email keep NULL and continue through OIDC or a later assignment.
ALTER TABLE users ADD COLUMN username text;

-- Backfill before adding the constraints so the loop can resolve collisions.
DO $$
DECLARE
  account record;
  base text;
  candidate text;
  suffix integer; /* begin backfill body */ BEGIN
  FOR account IN
    SELECT id, email FROM users WHERE email IS NOT NULL AND username IS NULL
    ORDER BY created_at, id COLLATE "C"
  LOOP
    base := lower(split_part(account.email, '@', 1));
    base := regexp_replace(base, '[^a-z0-9._-]+', '-', 'g');
    base := btrim(base, '.-_');
    IF length(base) < 3 THEN
      base := 'user';
    END IF;
    base := left(base, 32);
    base := rtrim(base, '.-_');
    IF length(base) < 3 THEN
      base := 'user';
    END IF;
    candidate := base;
    suffix := 1;
    WHILE EXISTS (SELECT 1 FROM users WHERE username = candidate) LOOP
      suffix := suffix + 1;
      candidate := left(base, 32 - length('-' || suffix)) || '-' || suffix;
    END LOOP;
    UPDATE users SET username = candidate WHERE id = account.id;
  END LOOP;
END $$;

ALTER TABLE users ADD CONSTRAINT users_username_normalized_check CHECK (
  username IS NULL OR (
    username = lower(btrim(username))
    AND username ~ '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$'
  )
);
CREATE UNIQUE INDEX users_username_unique ON users (username)
  WHERE username IS NOT NULL;

-- Password login throttling is keyed by the resolved account identity, so a
-- failed attempt through the email and through the username share one bucket.
-- Existing rows stay email-keyed and expire naturally within fifteen minutes.
ALTER TABLE auth_login_throttles RENAME COLUMN email_hash TO identifier_hash;
ALTER TABLE auth_login_throttles RENAME CONSTRAINT auth_login_throttles_email_hash_check
  TO auth_login_throttles_identifier_hash_check;

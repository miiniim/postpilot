-- Multi-tenant from day one: every row hangs off a workspace.
-- Times are unix milliseconds (UTC). IDs are short random strings.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',          -- free | pro (billing via merchant of record later)
  brand_limit INTEGER NOT NULL DEFAULT 5,
  billing_customer_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',          -- owner | editor | approver
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX members_user ON members(user_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                          -- sha256 of cookie value
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE brands (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#111111',
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  -- JSON: {"weekday":["08:00"],"weekend":["10:00"]}
  slots TEXT NOT NULL DEFAULT '{"weekday":["08:00"],"weekend":["10:00"]}',
  created_at INTEGER NOT NULL
);
CREATE INDEX brands_ws ON brands(workspace_id);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT REFERENCES brands(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,                       -- instagram | facebook | threads
  external_id TEXT NOT NULL,
  name TEXT,
  username TEXT,
  avatar_url TEXT,
  token_enc TEXT NOT NULL,                      -- AES-GCM, key in ENC_KEY secret
  token_expires_at INTEGER,                     -- null = does not expire
  status TEXT NOT NULL DEFAULT 'ok',            -- ok | reauth
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  UNIQUE (workspace_id, platform, external_id)
);
CREATE INDEX accounts_brand ON accounts(brand_id);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  filename TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX media_ws ON media(workspace_id, created_at);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                           -- photo | carousel | reel | story | text
  caption TEXT NOT NULL DEFAULT '',
  -- draft -> pending (needs approval) -> approved -> publishing -> published | partial | failed
  status TEXT NOT NULL DEFAULT 'draft',
  scheduled_at INTEGER,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'app',           -- app | mcp
  approved_at INTEGER,
  approved_by TEXT,
  published_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX posts_due ON posts(status, scheduled_at);
CREATE INDEX posts_ws_time ON posts(workspace_id, scheduled_at);

CREATE TABLE post_media (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES media(id),
  position INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'item',            -- item | cover
  PRIMARY KEY (post_id, media_id, role)
);

CREATE TABLE post_targets (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- queued -> processing (waiting on platform) -> published | failed
  status TEXT NOT NULL DEFAULT 'queued',
  options TEXT NOT NULL DEFAULT '{}',           -- e.g. {"trial":true,"share_to_feed":true}
  state TEXT NOT NULL DEFAULT '{}',             -- container ids etc. between cron ticks
  remote_id TEXT,
  permalink TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (post_id, account_id)
);
CREATE INDEX targets_work ON post_targets(status, next_attempt_at);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  brand_id TEXT,
  platform TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

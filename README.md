# Drippfeed

Fast social post scheduler with a built-in MCP server, so Claude can draft and schedule weeks of content and a person approves every post before it publishes.

- **Platforms (v1):** Instagram (photo, carousel, reel as Trial Reel by default, story), Facebook Pages (photo, multi-photo, reel, text), Threads (text, photo, carousel, video).
- **Approval gate:** posts from Claude land in *Approve*. Only a person signed in to the app can approve; API tokens can't.
- **Runs free:** one Cloudflare Worker (API + SPA + MCP + cron publisher), D1 (SQLite) and R2 (media, zero egress). ~16 KB gzipped JS, one request for first paint.
- **Multi-tenant from day one:** workspaces, members, per-workspace brand limit (`brand_limit`, default 5), encrypted per-account tokens (AES-256-GCM), privacy / terms / data-deletion endpoints for Meta App Review. Signups are closed until `SIGNUPS_OPEN=true` (the first account can always sign up).

## Layout

```
src/worker/        Cloudflare Worker (Hono)
  index.ts         routes, OAuth callbacks, media serving, cron entry
  posts.ts         brands, media, posts, approvals, bulk scheduling, slots
  publisher.ts     cron publisher: leasing, retries, video polling, token refresh
  mcp.ts           stateless MCP server (Streamable HTTP, JSON responses)
  platforms/       Meta Graph (IG + FB) and Threads clients
web/src/           Preact SPA (Approve inbox, Calendar, Composer, Settings)
migrations/        D1 schema
test/mock_graph.py mock Graph/Threads API for local publisher tests
```

## Develop

```bash
npm install
cp .dev.vars.example .dev.vars   # fill ENC_KEY (openssl rand -base64 32)
npm run db:migrate:local
npm run dev                       # http://localhost:5173
```

Trigger the publisher locally: `curl -X POST 'http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=drippfeed' -H 'content-type: application/json' -d '{"cron":"* * * * *"}'`.
To publish against the mock API, run `python3 test/mock_graph.py 8788` and add `META_GRAPH_BASE=http://localhost:8788` and `THREADS_GRAPH_BASE=http://localhost:8788` to `.dev.vars`.

## Deploy

See [docs/SETUP.md](docs/SETUP.md).

## MCP tools

`list_brands`, `next_open_slots`, `create_upload_urls` (one-time PUT URLs for local files), `import_media` (from https URL), `list_media`, `create_post`, `schedule_batch` (up to 120 posts per call, auto-slotted), `update_post`, `submit_for_approval`, `list_posts`, `get_post`, `delete_post`.

Connect with the URL from *Claude & settings* in the app: `https://<app>/mcp/<token>` (or `Authorization: Bearer <token>` on `/mcp`).

## Limits on the free plan

Publishing runs through Cloudflare Queues: the cron (every minute) leases due targets and enqueues one job per target, so posts publish in parallel and one slow account never blocks another. Lost jobs are re-dispatched when their lease expires; before any publish call the step is recorded, and a retry first checks whether the platform already published it, so a lost response never double-posts. Without a queue binding the cron publishes inline (TARGETS_PER_TICK at a time).

## Roadmap

YouTube, Bluesky, then TikTok / LinkedIn / Pinterest / Google Business Profile (need app review). X as a paid add-on. Billing through a merchant of record (Lemon Squeezy or Paddle). OAuth for the MCP server so it can be added in claude.ai without a token in the URL.

## Domain

Production domain: **drippfeed.com**. Add it in Cloudflare (Workers → drippfeed → Settings → Domains & Routes → Add custom domain), then set `APP_URL` to `https://drippfeed.com` and redeploy.

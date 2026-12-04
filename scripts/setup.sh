#!/usr/bin/env bash
# One-time Cloudflare setup + deploy. Run from the repo root after `npx wrangler login`.
set -euo pipefail
npm ci
if grep -q REPLACE_WITH_D1_ID wrangler.jsonc; then
  ID=$(npx wrangler d1 create postpilot 2>&1 | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)
  [ -n "$ID" ] || { echo "Could not create D1 database"; exit 1; }
  sed -i.bak "s/REPLACE_WITH_D1_ID/$ID/" wrangler.jsonc && rm -f wrangler.jsonc.bak
  echo "D1 database: $ID"
fi
npx wrangler r2 bucket create postpilot-media 2>/dev/null || echo "R2 bucket already exists"
npx wrangler d1 migrations apply postpilot --remote
npm run build
npx wrangler deploy
# Encryption key for platform tokens. Only set once: changing it makes stored tokens unreadable.
if ! npx wrangler secret list 2>/dev/null | grep -q ENC_KEY; then
  openssl rand -base64 32 | npx wrangler secret put ENC_KEY
fi
echo
echo "Deployed. Next: set APP_URL in wrangler.jsonc to the URL above, then run: npm run deploy"

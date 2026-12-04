#!/usr/bin/env bash
# Deploy command for Cloudflare Workers Builds (runs after `npm run build`).
set -euo pipefail
npx wrangler d1 migrations apply drippfeed --remote
npx wrangler deploy
# Generate the token-encryption key once. Never rotate it casually: stored tokens would become unreadable.
if ! npx wrangler secret list 2>/dev/null | grep -q '"ENC_KEY"'; then
  openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put ENC_KEY
fi

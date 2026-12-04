# Setup

## 1. Deploy to Cloudflare (free)

**From GitHub (recommended):** Cloudflare dashboard → Workers & Pages → Create → Import a repository → this repo. Build command `npm run build`, deploy command `./scripts/ci-deploy.sh`. Every push to `main` redeploys.

**Or from a terminal:**

```bash
npx wrangler login        # opens your browser, sign in / create a free Cloudflare account
./scripts/setup.sh        # creates the database + media bucket, deploys, sets the encryption key
```

Copy the `https://drippfeed.<you>.workers.dev` URL it prints, put it in `wrangler.jsonc` as `APP_URL`, then `npm run deploy`. Open the URL and create your account (the first account is the owner; signups stay closed after that).

## 2. Create the Meta app (Instagram + Facebook)

1. Go to <https://developers.facebook.com/apps> → **Create app**.
2. Use case: **Other** → app type **Business**. Name it Drippfeed.
3. In the app dashboard, add the product **Facebook Login for Business**. Under its *Settings*, add this to **Valid OAuth Redirect URIs**: `https://<APP_URL>/oauth/meta/callback`
4. Add the product **Instagram** → *API setup with Facebook login*.
5. **App settings → Basic**: set Privacy Policy URL `https://<APP_URL>/legal/privacy`, Terms URL `https://<APP_URL>/legal/terms`, User data deletion → Data deletion callback URL `https://<APP_URL>/legal/data-deletion`. Copy the **App ID** and **App Secret**.
6. Save them as secrets:
   ```bash
   npx wrangler secret put META_APP_ID
   npx wrangler secret put META_APP_SECRET
   ```
7. Leave the app in **Development** mode. Because you're the app admin, it works for your own Pages and Instagram accounts without App Review.

Your Instagram accounts must be Business or Creator accounts linked to a Facebook Page.

## 3. Threads (optional)

1. In the same Meta app, add the use case **Access the Threads API**.
2. Redirect callback URL: `https://<APP_URL>/oauth/threads/callback`. Uninstall / delete callbacks: `https://<APP_URL>/legal/data-deletion`.
3. Add your Threads account under **App roles → Roles → Threads Testers**, then accept the invite in Threads (Settings → Account → Website permissions).
4. `npx wrangler secret put THREADS_APP_ID` and `THREADS_APP_SECRET` (shown on the Threads use case settings page).

## 4. Connect accounts

In the app: **Brands & accounts** → add your brands → **Connect Instagram + Facebook** → pick the Pages → assign each account to a brand.

## 5. Connect Claude

**Claude & settings → Create Claude connection**, then add the URL as a custom connector in claude.ai (Settings → Connectors) or `claude mcp add --transport http drippfeed <url>` in Claude Code.

## Going public later (SaaS)

- Meta App Review for `instagram_content_publish`, `pages_manage_posts`, `pages_read_engagement`, `business_management` + Business Verification. Needs a screencast of the connect + publish flow.
- `SIGNUPS_OPEN=true`, Workers Paid, billing webhook to set `workspaces.plan` / `brand_limit`.

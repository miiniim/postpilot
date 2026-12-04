import type { Env } from "./env";
import { fromB64 } from "./util";

const wrap = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Drippfeed</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 16px;color:#111}h1{font-size:28px}h2{font-size:18px;margin-top:28px}</style></head><body>${body}</body></html>`;

export function legalPage(page: string, env: Env): string | null {
  const app = env.APP_URL.replace(/\/$/, "");
  if (page === "privacy") return wrap("Privacy policy", `<h1>Privacy policy</h1>
<p>Drippfeed schedules and publishes posts to social accounts you connect. This page explains what we store and why.</p>
<h2>What we collect</h2><p>Your email and a hashed password; the social accounts you connect (their ids, names, profile pictures and access tokens); and the posts and media you create.</p>
<h2>How we use it</h2><p>Only to publish the posts you approve, at the times you choose. We do not sell data or use it for advertising.</p>
<h2>Storage and security</h2><p>Access tokens are encrypted at rest (AES-256-GCM). Data is stored with Cloudflare.</p>
<h2>Deleting your data</h2><p>Disconnect an account in Settings to delete its tokens immediately, or see <a href="${app}/legal/data-deletion">data deletion</a> to delete everything.</p>`);
  if (page === "terms") return wrap("Terms", `<h1>Terms of service</h1><p>You are responsible for the content you schedule and for following each platform's rules. The service is provided as is. We may suspend accounts that abuse it.</p>`);
  if (page === "data-deletion") return wrap("Data deletion", `<h1>Data deletion</h1><p>To delete your data: disconnect each account under Accounts in the app, which deletes its tokens right away, then delete your workspace under Settings. You can also remove Drippfeed from Facebook under Settings &gt; Business Integrations, and we will delete the tokens we hold for it.</p>`);
  return null;
}

/** Verify Meta's signed_request (HMAC-SHA256 with the app secret). */
export async function parseSignedRequest(sr: string, secret: string): Promise<any | null> {
  const [sig, payload] = sr.split(".");
  if (!sig || !payload || !secret) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("HMAC", key, fromB64(sig), new TextEncoder().encode(payload));
  if (!ok) return null;
  return JSON.parse(new TextDecoder().decode(fromB64(payload)));
}

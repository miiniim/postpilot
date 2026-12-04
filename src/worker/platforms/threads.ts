import type { Env } from "../env";
import { graph, PlatformError } from "./graph";
import type { PublishCtx, StepResult } from "./meta";

let T = "https://graph.threads.net/v1.0";
export const threadsRedirect = (env: Env) => `${env.APP_URL.replace(/\/$/, "")}/oauth/threads/callback`;

export function threadsAuthUrl(env: Env, state: string) {
  const u = new URL("https://threads.net/oauth/authorize");
  u.searchParams.set("client_id", env.THREADS_APP_ID ?? "");
  u.searchParams.set("redirect_uri", threadsRedirect(env));
  u.searchParams.set("scope", "threads_basic,threads_content_publish");
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", state);
  return u.toString();
}

export async function threadsExchange(env: Env, code: string) {
  const short = await graph<{ access_token: string; user_id: string }>("POST", "https://graph.threads.net/oauth/access_token", {
    client_id: env.THREADS_APP_ID, client_secret: env.THREADS_APP_SECRET, grant_type: "authorization_code", redirect_uri: threadsRedirect(env), code,
  });
  const long = await graph<{ access_token: string; expires_in: number }>("GET", "https://graph.threads.net/access_token", {
    grant_type: "th_exchange_token", client_secret: env.THREADS_APP_SECRET, access_token: short.access_token,
  });
  const me = await graph<{ id: string; username: string; threads_profile_picture_url?: string }>("GET", `${T}/me`, {
    fields: "id,username,threads_profile_picture_url", access_token: long.access_token,
  });
  return {
    platform: "threads" as const,
    external_id: me.id,
    name: me.username,
    username: me.username,
    avatar_url: me.threads_profile_picture_url,
    token: long.access_token,
    expires_at: Date.now() + long.expires_in * 1000,
    meta: {},
  };
}

/** Long-lived Threads tokens last 60 days; refresh them well before that. */
export async function threadsRefresh(token: string) {
  const r = await graph<{ access_token: string; expires_in: number }>("GET", "https://graph.threads.net/refresh_access_token", { grant_type: "th_refresh_token", access_token: token });
  return { token: r.access_token, expires_at: Date.now() + r.expires_in * 1000 };
}

async function status(c: PublishCtx, container: string) {
  const r = await graph<{ status: string; error_message?: string }>("GET", `${T}/${container}`, { fields: "status,error_message", access_token: c.token });
  if (r.status === "ERROR" || r.status === "EXPIRED") throw new PlatformError(`Threads couldn't process the media: ${r.error_message ?? r.status}`, false);
  return r.status;
}

export async function publishThreads(c: PublishCtx): Promise<StepResult> {
  if (c.env.THREADS_GRAPH_BASE) T = `${c.env.THREADS_GRAPH_BASE}/v1.0`;
  const base = `${T}/${c.externalId}`;
  const s = c.state;
  const text = c.caption.length > 500 ? c.caption.slice(0, 497) + "..." : c.caption;
  const item = (m: { url: string; mime: string }, extra: Record<string, string | boolean>) =>
    m.mime.startsWith("video/") ? { media_type: "VIDEO", video_url: m.url, ...extra } : { media_type: "IMAGE", image_url: m.url, ...extra };

  if (!s.container) {
    if (c.kind === "text") {
      s.container = (await graph<{ id: string }>("POST", `${base}/threads`, { media_type: "TEXT", text, access_token: c.token })).id;
    } else if (c.kind === "carousel") {
      s.children ??= [];
      for (const m of c.media.slice(s.children.length, s.children.length + 6)) {
        s.children.push((await graph<{ id: string }>("POST", `${base}/threads`, { ...item(m, { is_carousel_item: true }), access_token: c.token })).id);
      }
      if (s.children.length < c.media.length) return { done: false, state: s, retryInMs: 0 };
      s.ready ??= [];
      for (const ch of s.children) {
        if (s.ready.includes(ch)) continue;
        if ((await status(c, ch)) !== "FINISHED") return { done: false, state: s, retryInMs: 30_000 };
        s.ready.push(ch);
      }
      s.container = (await graph<{ id: string }>("POST", `${base}/threads`, { media_type: "CAROUSEL", children: s.children.join(","), text, access_token: c.token })).id;
    } else if (c.kind === "photo" || c.kind === "reel") {
      s.container = (await graph<{ id: string }>("POST", `${base}/threads`, { ...item(c.media[0], { text }), access_token: c.token })).id;
    } else {
      throw new PlatformError(`Threads doesn't support ${c.kind}`, false);
    }
  }
  const st = await status(c, s.container);
  if (st === "IN_PROGRESS") return { done: false, state: s, retryInMs: 30_000 };
  // A previous attempt may have published and lost the response. Don't post twice.
  if (st === "PUBLISHED" || s.publish_at) {
    try {
      const r = await graph<{ data: { id: string; permalink?: string; timestamp: string; text?: string }[] }>("GET", `${base}/threads`, { fields: "id,permalink,timestamp,text", limit: 10, access_token: c.token });
      const found = r.data?.find((m) => Date.parse(m.timestamp) >= (s.publish_at ?? Date.now() - 3_600_000) - 120_000 && (m.text ?? "") === text);
      if (found) return { done: true, remote_id: found.id, permalink: found.permalink };
    } catch { /* fall through */ }
    if (st === "PUBLISHED") throw new PlatformError("Threads says this was published but it couldn't be found", false);
  }
  s.publish_at = Date.now();
  await c.persist?.();
  const pub = await graph<{ id: string }>("POST", `${base}/threads_publish`, { creation_id: s.container, access_token: c.token });
  let permalink: string | undefined;
  try {
    permalink = (await graph<{ permalink?: string }>("GET", `${T}/${pub.id}`, { fields: "permalink", access_token: c.token })).permalink;
  } catch { /* ignore */ }
  return { done: true, remote_id: pub.id, permalink };
}

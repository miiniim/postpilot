import type { Env } from "../env";
import { graph, PlatformError } from "./graph";

const FB_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "business_management",
  "instagram_basic",
  "instagram_content_publish",
];

const G = (env: Env) => `${env.META_GRAPH_BASE ?? "https://graph.facebook.com"}/${env.GRAPH_VERSION}`;
export const metaRedirect = (env: Env) => `${env.APP_URL.replace(/\/$/, "")}/oauth/meta/callback`;

export function metaAuthUrl(env: Env, state: string) {
  const u = new URL(`https://www.facebook.com/${env.GRAPH_VERSION}/dialog/oauth`);
  u.searchParams.set("client_id", env.META_APP_ID);
  u.searchParams.set("redirect_uri", metaRedirect(env));
  u.searchParams.set("state", state);
  // Facebook Login for Business apps pick permissions from a login configuration.
  if (env.META_CONFIG_ID) u.searchParams.set("config_id", env.META_CONFIG_ID);
  else u.searchParams.set("scope", FB_SCOPES.join(","));
  u.searchParams.set("response_type", "code");
  return u.toString();
}

export interface DiscoveredAccount {
  platform: "facebook" | "instagram";
  external_id: string;
  name: string;
  username?: string;
  avatar_url?: string;
  token: string;
  meta: Record<string, unknown>;
}

/** Code -> long-lived user token -> every Page (and its Instagram account) the user manages. */
export async function metaExchange(env: Env, code: string): Promise<DiscoveredAccount[]> {
  const short = await graph<{ access_token: string }>("GET", `${G(env)}/oauth/access_token`, {
    client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: metaRedirect(env), code,
  });
  const long = await graph<{ access_token: string }>("GET", `${G(env)}/oauth/access_token`, {
    grant_type: "fb_exchange_token", client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: short.access_token,
  });
  // Page tokens derived from a long-lived user token don't expire.
  const pages = await graph<{ data: any[] }>("GET", `${G(env)}/me/accounts`, {
    fields: "id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}",
    limit: 100,
    access_token: long.access_token,
  });
  const out: DiscoveredAccount[] = [];
  for (const p of pages.data ?? []) {
    out.push({ platform: "facebook", external_id: p.id, name: p.name, avatar_url: p.picture?.data?.url, token: p.access_token, meta: {} });
    const ig = p.instagram_business_account;
    if (ig) out.push({ platform: "instagram", external_id: ig.id, name: ig.name || ig.username, username: ig.username, avatar_url: ig.profile_picture_url, token: p.access_token, meta: { page_id: p.id } });
  }
  return out;
}

export interface PublishCtx {
  env: Env;
  token: string;
  externalId: string;
  kind: "photo" | "carousel" | "reel" | "story" | "text";
  caption: string;
  media: { url: string; mime: string }[];
  coverUrl?: string;
  options: { trial?: boolean; share_to_feed?: boolean };
  state: Record<string, any>;
  /** Save state now (before a call that makes something public). */
  persist?: () => Promise<void>;
}

export type StepResult =
  | { done: true; remote_id: string; permalink?: string }
  | { done: false; state: Record<string, any>; retryInMs: number };

const isVideo = (m: { mime: string }) => m.mime.startsWith("video/");

// ---------------- Instagram ----------------

async function igStatus(c: PublishCtx, container: string) {
  const r = await graph<{ status_code: string; status?: string }>("GET", `${G(c.env)}/${container}`, { fields: "status_code,status", access_token: c.token });
  if (r.status_code === "ERROR" || r.status_code === "EXPIRED") throw new PlatformError(`Instagram couldn't process the media: ${r.status ?? r.status_code}`, false);
  return r.status_code; // IN_PROGRESS | FINISHED | PUBLISHED
}

/**
 * One step of Instagram publishing. Video containers take a while to process,
 * so this returns {done:false} and the cron picks it up again next minute.
 */
export async function publishInstagram(c: PublishCtx): Promise<StepResult> {
  const base = `${G(c.env)}/${c.externalId}`;
  const s = c.state;

  if (!s.container) {
    if (c.kind === "carousel") {
      s.children ??= [];
      // A few children per tick keeps each run well under the Workers subrequest cap.
      for (const m of c.media.slice(s.children.length, s.children.length + 6)) {
        const r = await graph<{ id: string }>("POST", `${base}/media`, isVideo(m)
          ? { media_type: "VIDEO", video_url: m.url, is_carousel_item: true, access_token: c.token }
          : { image_url: m.url, is_carousel_item: true, access_token: c.token });
        s.children.push(r.id);
      }
      if (s.children.length < c.media.length) return { done: false, state: s, retryInMs: 0 };
      s.ready ??= [];
      for (const ch of s.children) {
        if (s.ready.includes(ch)) continue;
        if ((await igStatus(c, ch)) !== "FINISHED") return { done: false, state: s, retryInMs: 30_000 };
        s.ready.push(ch);
      }
      s.container = (await graph<{ id: string }>("POST", `${base}/media`, { media_type: "CAROUSEL", children: s.children.join(","), caption: c.caption, access_token: c.token })).id;
    } else if (c.kind === "photo") {
      s.container = (await graph<{ id: string }>("POST", `${base}/media`, { image_url: c.media[0].url, caption: c.caption, access_token: c.token })).id;
    } else if (c.kind === "reel") {
      s.container = (await graph<{ id: string }>("POST", `${base}/media`, {
        media_type: "REELS",
        video_url: c.media[0].url,
        caption: c.caption,
        cover_url: c.coverUrl,
        share_to_feed: c.options.share_to_feed ?? true,
        trial_params: c.options.trial ? JSON.stringify({ graduation_strategy: "MANUAL" }) : undefined,
        access_token: c.token,
      })).id;
    } else if (c.kind === "story") {
      const m = c.media[0];
      s.container = (await graph<{ id: string }>("POST", `${base}/media`, isVideo(m)
        ? { media_type: "STORIES", video_url: m.url, access_token: c.token }
        : { media_type: "STORIES", image_url: m.url, access_token: c.token })).id;
    } else {
      throw new PlatformError("Instagram doesn't support text-only posts", false);
    }
  }

  const st = await igStatus(c, s.container);
  if (st === "IN_PROGRESS") return { done: false, state: s, retryInMs: c.kind === "reel" ? 30_000 : 10_000 };

  // A previous attempt may have published and lost the response. Don't post twice.
  if (st === "PUBLISHED" || s.publish_at) {
    const found = await findRecentIg(c, s.publish_at ?? Date.now() - 3_600_000);
    if (found) return { done: true, remote_id: found.id, permalink: found.permalink };
    if (st === "PUBLISHED") throw new PlatformError("Instagram says this was published but it couldn't be found", false);
  }
  s.publish_at = Date.now();
  await c.persist?.();
  const pub = await graph<{ id: string }>("POST", `${base}/media_publish`, { creation_id: s.container, access_token: c.token });
  let permalink: string | undefined;
  try {
    permalink = (await graph<{ permalink?: string }>("GET", `${G(c.env)}/${pub.id}`, { fields: "permalink", access_token: c.token })).permalink;
  } catch { /* published fine; permalink is a nice-to-have */ }
  return { done: true, remote_id: pub.id, permalink };
}

async function findRecentIg(c: PublishCtx, since: number) {
  try {
    const r = await graph<{ data: { id: string; permalink?: string; timestamp: string; caption?: string }[] }>("GET", `${G(c.env)}/${c.externalId}/media`, {
      fields: "id,permalink,timestamp,caption", limit: 10, access_token: c.token,
    });
    return r.data?.find((m) => Date.parse(m.timestamp) >= since - 120_000 && (m.caption ?? "") === c.caption) ?? null;
  } catch {
    return null;
  }
}

async function findRecentFb(c: PublishCtx, since: number) {
  try {
    const r = await graph<{ data: { id: string; permalink_url?: string; created_time: string; message?: string }[] }>("GET", `${G(c.env)}/${c.externalId}/published_posts`, {
      fields: "id,permalink_url,created_time,message", limit: 10, access_token: c.token,
    });
    return r.data?.find((p) => Date.parse(p.created_time) >= since - 120_000 && (p.message ?? "") === c.caption) ?? null;
  } catch {
    return null;
  }
}

// ---------------- Facebook Page ----------------

export async function publishFacebook(c: PublishCtx): Promise<StepResult> {
  const base = `${G(c.env)}/${c.externalId}`;
  const s = c.state;
  let postId: string;

  // A previous attempt may have posted and lost the response. Don't post twice.
  if (s.post_at && c.kind !== "reel") {
    const found = await findRecentFb(c, s.post_at);
    if (found) return { done: true, remote_id: found.id, permalink: found.permalink_url };
  }
  if (c.kind === "reel" && s.reel_finish_at && s.video_id) {
    try {
      const v = await graph<{ status?: { video_status?: string } }>("GET", `${G(c.env)}/${s.video_id}`, { fields: "status", access_token: c.token });
      if (v.status?.video_status && v.status.video_status !== "error") return { done: true, remote_id: s.video_id, permalink: `https://www.facebook.com/reel/${s.video_id}` };
    } catch { /* fall through and retry */ }
  }
  const markPosting = async () => { s.post_at = Date.now(); await c.persist?.(); };

  if (c.kind === "text") {
    await markPosting();
    postId = (await graph<{ id: string }>("POST", `${base}/feed`, { message: c.caption, access_token: c.token })).id;
  } else if (c.kind === "photo") {
    await markPosting();
    const r = await graph<{ id: string; post_id?: string }>("POST", `${base}/photos`, { url: c.media[0].url, message: c.caption, access_token: c.token });
    postId = r.post_id ?? r.id;
  } else if (c.kind === "carousel") {
    const images = c.media.filter((m) => !isVideo(m));
    if (!images.length) throw new PlatformError("Facebook multi-photo posts need images", false);
    const s = c.state;
    s.photos ??= [];
    for (const m of images.slice(s.photos.length)) {
      s.photos.push((await graph<{ id: string }>("POST", `${base}/photos`, { url: m.url, published: false, access_token: c.token })).id);
    }
    const params: Record<string, string> = { message: c.caption, access_token: c.token };
    s.photos.forEach((p: string, i: number) => (params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: p })));
    await markPosting();
    postId = (await graph<{ id: string }>("POST", `${base}/feed`, params)).id;
  } else if (c.kind === "reel") {
    if (!s.video_id) {
      const start = await graph<{ video_id: string; upload_url: string }>("POST", `${base}/video_reels`, { upload_phase: "start", access_token: c.token });
      s.video_id = start.video_id;
      s.upload_url = start.upload_url;
      await c.persist?.();
    }
    if (!s.uploaded) {
      await graph("POST", s.upload_url, {}, { Authorization: `OAuth ${c.token}`, file_url: c.media[0].url });
      s.uploaded = true;
    }
    s.reel_finish_at = Date.now();
    await c.persist?.();
    await graph("POST", `${base}/video_reels`, { upload_phase: "finish", video_id: s.video_id, video_state: "PUBLISHED", description: c.caption, access_token: c.token });
    return { done: true, remote_id: s.video_id, permalink: `https://www.facebook.com/reel/${s.video_id}` };
  } else {
    throw new PlatformError(`Facebook Pages don't support ${c.kind} here yet`, false);
  }

  let permalink: string | undefined;
  try {
    permalink = (await graph<{ permalink_url?: string }>("GET", `${G(c.env)}/${postId}`, { fields: "permalink_url", access_token: c.token })).permalink_url;
  } catch { /* ignore */ }
  return { done: true, remote_id: postId, permalink };
}

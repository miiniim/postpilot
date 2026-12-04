import type { Ctx, Env } from "./env";
import { HttpError, id, now, parseJSON } from "./util";
import { addDays, localDate, zonedToUtc } from "./time";

export type Kind = "photo" | "carousel" | "reel" | "story" | "text";
export type Platform = "instagram" | "facebook" | "threads";
export const KINDS: Kind[] = ["photo", "carousel", "reel", "story", "text"];

/** Which post kinds each platform can publish. */
export const SUPPORTS: Record<Platform, Kind[]> = {
  instagram: ["photo", "carousel", "reel", "story"],
  facebook: ["photo", "carousel", "reel", "text"],
  threads: ["photo", "carousel", "reel", "text"],
};

export interface PostInput {
  brand_id: string;
  kind: Kind;
  caption?: string;
  media_ids?: string[];
  cover_media_id?: string | null;
  account_ids?: string[];
  scheduled_at?: number | string | null;
  notes?: string | null;
  /** Instagram reels: post as a Trial Reel first (default true). */
  trial?: boolean;
  source?: "app" | "mcp";
}

export function mediaUrl(env: Env, r2Key: string) {
  return `${env.APP_URL.replace(/\/$/, "")}/m/${r2Key}`;
}

function toMs(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new HttpError(400, `Bad date: ${v}`);
  return t;
}

// ---------- brands & accounts ----------

export async function listBrands(env: Env, ctx: Ctx) {
  const { results } = await env.DB.prepare("SELECT id, name, color, timezone, slots FROM brands WHERE workspace_id = ? ORDER BY created_at").bind(ctx.workspaceId).all<any>();
  return results.map((b) => ({ ...b, slots: parseJSON(b.slots, {}) }));
}

export async function createBrand(env: Env, ctx: Ctx, input: { name: string; color?: string; timezone?: string; slots?: unknown }) {
  if (!input.name?.trim()) throw new HttpError(400, "Brand name is required");
  const ws = await env.DB.prepare("SELECT brand_limit, (SELECT COUNT(*) FROM brands WHERE workspace_id = ?) AS n FROM workspaces WHERE id = ?").bind(ctx.workspaceId, ctx.workspaceId).first<{ brand_limit: number; n: number }>();
  if (ws && ws.n >= ws.brand_limit) throw new HttpError(402, `Your plan allows ${ws.brand_limit} brands`);
  const bid = id();
  await env.DB.prepare("INSERT INTO brands (id, workspace_id, name, color, timezone, slots, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(bid, ctx.workspaceId, input.name.trim(), input.color ?? "#111111", input.timezone ?? "America/Los_Angeles",
      JSON.stringify(input.slots ?? { weekday: ["08:00"], weekend: ["10:00"] }), now()).run();
  return bid;
}

export async function updateBrand(env: Env, ctx: Ctx, brandId: string, patch: { name?: string; color?: string; timezone?: string; slots?: unknown }) {
  const b = await brandOr404(env, ctx, brandId);
  await env.DB.prepare("UPDATE brands SET name = ?, color = ?, timezone = ?, slots = ? WHERE id = ?")
    .bind(patch.name ?? b.name, patch.color ?? b.color, patch.timezone ?? b.timezone, patch.slots ? JSON.stringify(patch.slots) : b.slots, brandId).run();
}

async function brandOr404(env: Env, ctx: Ctx, brandId: string) {
  const b = await env.DB.prepare("SELECT * FROM brands WHERE id = ? AND workspace_id = ?").bind(brandId, ctx.workspaceId).first<any>();
  if (!b) throw new HttpError(404, "Brand not found");
  return b;
}

export async function listAccounts(env: Env, ctx: Ctx) {
  const { results } = await env.DB.prepare(
    "SELECT id, brand_id, platform, external_id, name, username, avatar_url, status, token_expires_at FROM accounts WHERE workspace_id = ? ORDER BY platform, name",
  ).bind(ctx.workspaceId).all<any>();
  return results;
}

// ---------- media ----------

export async function listMedia(env: Env, ctx: Ctx, limit = 60) {
  const { results } = await env.DB.prepare("SELECT id, r2_key, mime, size, width, height, filename, created_at FROM media WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(ctx.workspaceId, limit).all<any>();
  return results.map((m) => ({ ...m, url: mediaUrl(env, m.r2_key) }));
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov" };

export async function storeMedia(env: Env, ctx: Ctx, body: ReadableStream | ArrayBuffer, mime: string, size: number, filename?: string, dims?: { width?: number; height?: number }) {
  const ext = EXT[mime];
  if (!ext) throw new HttpError(415, `Unsupported file type ${mime}. Use JPEG, PNG, MP4 or MOV.`);
  if (size > 300 * 1024 * 1024) throw new HttpError(413, "Max file size is 300 MB");
  const mid = id();
  const key = `${id(24)}.${ext}`;
  await env.MEDIA.put(key, body, { httpMetadata: { contentType: mime, cacheControl: "public, max-age=31536000, immutable" } });
  await env.DB.prepare("INSERT INTO media (id, workspace_id, r2_key, mime, size, width, height, filename, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(mid, ctx.workspaceId, key, mime, size, dims?.width ?? null, dims?.height ?? null, filename ?? null, now()).run();
  return { id: mid, url: mediaUrl(env, key), mime };
}

export async function importMediaFromUrl(env: Env, ctx: Ctx, url: string, filename?: string) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new HttpError(400, "Only https URLs can be imported");
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new HttpError(400, `Could not download ${url} (${res.status})`);
  let mime = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!EXT[mime]) mime = guessMime(u.pathname) ?? mime;
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > 0) {
    // Stream straight into R2 without buffering the whole file in memory.
    const fixed = new FixedLengthStream(len);
    res.body.pipeTo(fixed.writable);
    return storeMedia(env, ctx, fixed.readable, mime, len, filename ?? u.pathname.split("/").pop());
  }
  const buf = await res.arrayBuffer();
  return storeMedia(env, ctx, buf, mime, buf.byteLength, filename ?? u.pathname.split("/").pop());
}

function guessMime(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  return ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime" } as Record<string, string>)[ext ?? ""];
}

// ---------- posts ----------

export async function listPosts(env: Env, ctx: Ctx, q: { from?: number; to?: number; status?: string; brand_id?: string; limit?: number }) {
  const where = ["p.workspace_id = ?"];
  const args: unknown[] = [ctx.workspaceId];
  if (q.from) { where.push("(p.scheduled_at IS NULL OR p.scheduled_at >= ?)"); args.push(q.from); }
  if (q.to) { where.push("(p.scheduled_at IS NULL OR p.scheduled_at < ?)"); args.push(q.to); }
  if (q.status) { where.push(`p.status IN (${q.status.split(",").map(() => "?").join(",")})`); args.push(...q.status.split(",")); }
  if (q.brand_id) { where.push("p.brand_id = ?"); args.push(q.brand_id); }
  args.push(Math.min(q.limit ?? 200, 500));
  const { results: posts } = await env.DB.prepare(
    `SELECT p.* FROM posts p WHERE ${where.join(" AND ")} ORDER BY COALESCE(p.scheduled_at, p.created_at) LIMIT ?`,
  ).bind(...args).all<any>();
  return hydrate(env, posts);
}

export async function getPost(env: Env, ctx: Ctx, postId: string) {
  const p = await env.DB.prepare("SELECT * FROM posts WHERE id = ? AND workspace_id = ?").bind(postId, ctx.workspaceId).first<any>();
  if (!p) throw new HttpError(404, "Post not found");
  return (await hydrate(env, [p]))[0];
}

/** Attach media + targets to posts in two queries total. */
async function hydrate(env: Env, posts: any[]) {
  if (!posts.length) return [];
  const ids = posts.map((p) => p.id);
  const ph = ids.map(() => "?").join(",");
  const [media, targets] = await env.DB.batch([
    env.DB.prepare(`SELECT pm.post_id, pm.position, pm.role, m.id, m.r2_key, m.mime, m.width, m.height FROM post_media pm JOIN media m ON m.id = pm.media_id WHERE pm.post_id IN (${ph}) ORDER BY pm.position`).bind(...ids),
    env.DB.prepare(`SELECT t.id, t.post_id, t.account_id, t.status, t.options, t.remote_id, t.permalink, t.error, a.platform, a.name, a.username FROM post_targets t JOIN accounts a ON a.id = t.account_id WHERE t.post_id IN (${ph})`).bind(...ids),
  ]);
  return posts.map((p) => ({
    ...p,
    media: (media.results as any[]).filter((m) => m.post_id === p.id && m.role === "item").map((m) => ({ id: m.id, mime: m.mime, url: mediaUrl(env, m.r2_key), width: m.width, height: m.height })),
    cover: (media.results as any[]).filter((m) => m.post_id === p.id && m.role === "cover").map((m) => ({ id: m.id, url: mediaUrl(env, m.r2_key) }))[0] ?? null,
    targets: (targets.results as any[]).filter((t) => t.post_id === p.id).map((t) => ({ ...t, options: parseJSON(t.options, {}) })),
  }));
}

function checkShape(kind: Kind, mimes: string[]) {
  if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
  const n = mimes.length;
  const videos = mimes.filter((m) => m.startsWith("video/")).length;
  if (kind === "text" && n) throw new HttpError(400, "Text posts have no media");
  if (kind === "photo" && (n !== 1 || videos)) throw new HttpError(400, "A photo post needs exactly 1 image");
  if (kind === "carousel" && (n < 2 || n > 20)) throw new HttpError(400, "A carousel needs 2 to 20 items");
  if (kind === "reel" && (n !== 1 || videos !== 1)) throw new HttpError(400, "A reel needs exactly 1 video");
  if (kind === "story" && n !== 1) throw new HttpError(400, "A story needs exactly 1 image or video");
}

async function validate(env: Env, ctx: Ctx, kind: Kind, mediaIds: string[], accountIds: string[]) {
  if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
  let mimes: string[] = [];
  if (mediaIds.length) {
    const { results } = await env.DB.prepare(`SELECT id, mime FROM media WHERE workspace_id = ? AND id IN (${mediaIds.map(() => "?").join(",")})`).bind(ctx.workspaceId, ...mediaIds).all<{ id: string; mime: string }>();
    if (results.length !== new Set(mediaIds).size) throw new HttpError(400, "Some media ids were not found");
    const byId = new Map(results.map((r) => [r.id, r.mime]));
    mimes = mediaIds.map((m) => byId.get(m)!);
  }
  checkShape(kind, mimes);

  if (accountIds.length) {
    const { results } = await env.DB.prepare(`SELECT id, platform, name FROM accounts WHERE workspace_id = ? AND id IN (${accountIds.map(() => "?").join(",")})`).bind(ctx.workspaceId, ...accountIds).all<{ id: string; platform: Platform; name: string }>();
    if (results.length !== new Set(accountIds).size) throw new HttpError(400, "Some account ids were not found");
    for (const a of results) if (!SUPPORTS[a.platform].includes(kind)) throw new HttpError(400, `${a.platform} (${a.name}) can't publish a ${kind}`);
    return results;
  }
  return [];
}

export async function createPost(env: Env, ctx: Ctx, input: PostInput) {
  await brandOr404(env, ctx, input.brand_id);
  const mediaIds = input.media_ids ?? [];
  let accountIds = input.account_ids;
  if (!accountIds) {
    // Default: every connected account of this brand that supports the kind.
    const { results } = await env.DB.prepare("SELECT id, platform FROM accounts WHERE workspace_id = ? AND brand_id = ?").bind(ctx.workspaceId, input.brand_id).all<{ id: string; platform: Platform }>();
    accountIds = results.filter((a) => SUPPORTS[a.platform].includes(input.kind)).map((a) => a.id);
  }
  const accounts = await validate(env, ctx, input.kind, mediaIds, accountIds);
  const pid = id();
  const t = now();
  const stmts = [
    env.DB.prepare("INSERT INTO posts (id, workspace_id, brand_id, kind, caption, status, scheduled_at, notes, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(pid, ctx.workspaceId, input.brand_id, input.kind, input.caption ?? "", "draft", toMs(input.scheduled_at), input.notes ?? null, input.source ?? "app", t, t),
    ...mediaIds.map((m, i) => env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,?, 'item')").bind(pid, m, i)),
    ...accounts.map((a) => env.DB.prepare("INSERT INTO post_targets (id, post_id, account_id, options) VALUES (?,?,?,?)").bind(id(), pid, a.id, JSON.stringify(targetOptions(a.platform, input)))),
  ];
  if (input.cover_media_id) stmts.push(env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,0,'cover')").bind(pid, input.cover_media_id));
  await env.DB.batch(stmts);
  return getPost(env, ctx, pid);
}

function targetOptions(platform: Platform, input: Pick<PostInput, "kind" | "trial">) {
  if (platform === "instagram" && input.kind === "reel") return { trial: input.trial ?? true, share_to_feed: true };
  return {};
}

const EDITABLE = new Set(["draft", "pending", "approved", "failed"]);

export async function updatePost(env: Env, ctx: Ctx, postId: string, patch: Partial<PostInput>) {
  const p = await getPost(env, ctx, postId);
  if (!EDITABLE.has(p.status)) throw new HttpError(409, `Can't edit a post that is ${p.status}`);
  const kind = (patch.kind ?? p.kind) as Kind;
  const mediaIds = patch.media_ids ?? p.media.map((m: any) => m.id);
  const accountIds = patch.account_ids ?? p.targets.map((t: any) => t.account_id);
  const accounts = await validate(env, ctx, kind, mediaIds, accountIds);
  const contentChanged = patch.kind !== undefined || patch.caption !== undefined || patch.media_ids !== undefined || patch.cover_media_id !== undefined || patch.account_ids !== undefined || patch.trial !== undefined;
  // Approval covers the exact content. If the content changes, it needs approving again.
  const status = contentChanged && p.status === "approved" ? "pending" : p.status === "failed" ? "pending" : p.status;
  const stmts = [
    env.DB.prepare("UPDATE posts SET kind = ?, caption = ?, scheduled_at = ?, notes = ?, status = ?, approved_at = CASE WHEN ? = 'approved' THEN approved_at ELSE NULL END, updated_at = ? WHERE id = ?")
      .bind(kind, patch.caption ?? p.caption, patch.scheduled_at !== undefined ? toMs(patch.scheduled_at) : p.scheduled_at, patch.notes !== undefined ? patch.notes : p.notes, status, status, now(), postId),
  ];
  if (patch.media_ids) {
    stmts.push(env.DB.prepare("DELETE FROM post_media WHERE post_id = ? AND role = 'item'").bind(postId));
    mediaIds.forEach((m: string, i: number) => stmts.push(env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,?,'item')").bind(postId, m, i)));
  }
  if (patch.cover_media_id !== undefined) {
    stmts.push(env.DB.prepare("DELETE FROM post_media WHERE post_id = ? AND role = 'cover'").bind(postId));
    if (patch.cover_media_id) stmts.push(env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,0,'cover')").bind(postId, patch.cover_media_id));
  }
  if (patch.account_ids || patch.kind || patch.trial !== undefined) {
    stmts.push(env.DB.prepare("DELETE FROM post_targets WHERE post_id = ?").bind(postId));
    for (const a of accounts) stmts.push(env.DB.prepare("INSERT INTO post_targets (id, post_id, account_id, options) VALUES (?,?,?,?)").bind(id(), postId, a.id, JSON.stringify(targetOptions(a.platform, { kind, trial: patch.trial ?? p.targets.find((t: any) => t.options?.trial !== undefined)?.options.trial }))));
  } else if (p.status === "failed") {
    stmts.push(env.DB.prepare("UPDATE post_targets SET status = 'queued', error = NULL, attempts = 0, next_attempt_at = 0, state = '{}' WHERE post_id = ? AND status = 'failed'").bind(postId));
  }
  await env.DB.batch(stmts);
  return getPost(env, ctx, postId);
}

export async function submitPost(env: Env, ctx: Ctx, postId: string) {
  const p = await getPost(env, ctx, postId);
  if (p.status !== "draft") throw new HttpError(409, `Post is already ${p.status}`);
  await env.DB.prepare("UPDATE posts SET status = 'pending', updated_at = ? WHERE id = ?").bind(now(), postId).run();
  return getPost(env, ctx, postId);
}

/** Only a signed-in person can approve. API tokens (MCP) cannot. */
export async function approvePost(env: Env, ctx: Ctx, postId: string) {
  if (ctx.via !== "session") throw new HttpError(403, "Only a person signed in to the app can approve posts");
  const p = await getPost(env, ctx, postId);
  if (!["draft", "pending"].includes(p.status)) throw new HttpError(409, `Post is ${p.status}`);
  if (!p.scheduled_at) throw new HttpError(400, "Pick a time before approving");
  if (!p.targets.length) throw new HttpError(400, "Pick at least one account");
  await env.DB.batch([
    env.DB.prepare("UPDATE posts SET status = 'approved', approved_at = ?, approved_by = ?, updated_at = ? WHERE id = ?").bind(now(), ctx.userId, now(), postId),
    env.DB.prepare("UPDATE post_targets SET status = 'queued', error = NULL, attempts = 0, next_attempt_at = 0, state = '{}' WHERE post_id = ? AND status != 'published'").bind(postId),
  ]);
  return getPost(env, ctx, postId);
}

export async function unapprovePost(env: Env, ctx: Ctx, postId: string) {
  const p = await getPost(env, ctx, postId);
  if (p.status !== "approved") throw new HttpError(409, `Post is ${p.status}`);
  await env.DB.prepare("UPDATE posts SET status = 'pending', approved_at = NULL, updated_at = ? WHERE id = ? AND status = 'approved'").bind(now(), postId).run();
  return getPost(env, ctx, postId);
}

export async function deletePost(env: Env, ctx: Ctx, postId: string) {
  const p = await getPost(env, ctx, postId);
  if (p.status === "publishing") throw new HttpError(409, "This post is publishing right now");
  await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(postId).run();
}

/** Next open posting slots for a brand, in its own time zone. */
export async function nextSlots(env: Env, ctx: Ctx, brandId: string, count = 7) {
  const b = await brandOr404(env, ctx, brandId);
  const slots = parseJSON<{ weekday?: string[]; weekend?: string[] }>(b.slots, {});
  const { results } = await env.DB.prepare("SELECT scheduled_at FROM posts WHERE brand_id = ? AND scheduled_at > ? AND status NOT IN ('failed')").bind(brandId, now()).all<{ scheduled_at: number }>();
  const taken = new Set(results.map((r) => r.scheduled_at));
  const out: { at: number; iso: string; local: string }[] = [];
  let day = localDate(now(), b.timezone).date;
  for (let i = 0; i < 120 && out.length < count; i++, day = addDays(day, 1)) {
    const dow = new Date(day + "T12:00:00Z").getUTCDay();
    const times = dow === 0 || dow === 6 ? slots.weekend ?? [] : slots.weekday ?? [];
    for (const time of times) {
      const at = zonedToUtc(day, time, b.timezone);
      if (at > now() + 5 * 60_000 && !taken.has(at)) out.push({ at, iso: new Date(at).toISOString(), local: `${day} ${time} ${b.timezone}` });
      if (out.length >= count) break;
    }
  }
  return out;
}

// ---------- bulk (a month+ at a time) ----------

export interface BulkItem extends Omit<PostInput, "brand_id"> {
  media_urls?: string[];
}

/**
 * Create many posts in one call. Items without scheduled_at get the brand's next open slots, in order.
 * Each item is independent: one bad item doesn't stop the rest.
 */
export async function createPostsBulk(env: Env, ctx: Ctx, brandId: string, items: BulkItem[], opts: { submit?: boolean } = {}) {
  // Written to use a handful of DB round trips no matter how many posts (Workers cap queries per request).
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, "posts must be a non-empty array");
  if (items.length > 120) throw new HttpError(400, "Max 120 posts per call");
  await brandOr404(env, ctx, brandId);
  const urlCount = items.reduce((n, i) => n + (i.media_urls?.length ?? 0), 0);
  if (urlCount > 30) throw new HttpError(400, "Too many media_urls in one call (max 30). Use create_upload_urls for big batches.");

  const needSlots = items.filter((i) => !i.scheduled_at).length;
  const slots = needSlots ? await nextSlots(env, ctx, brandId, needSlots) : [];
  const { results: accts } = await env.DB.prepare("SELECT id, platform, name, brand_id FROM accounts WHERE workspace_id = ?").bind(ctx.workspaceId).all<{ id: string; platform: Platform; name: string; brand_id: string | null }>();

  // Import any URLs first.
  const imported = new Map<string, string>();
  for (const it of items) for (const u of it.media_urls ?? []) {
    if (!imported.has(u)) {
      try { imported.set(u, (await importMediaFromUrl(env, ctx, u)).id); } catch (e) { imported.set(u, `ERR:${(e as Error).message}`); }
    }
  }

  const allMedia = [...new Set(items.flatMap((i) => [...(i.media_ids ?? []), ...(i.cover_media_id ? [i.cover_media_id] : [])]))];
  const mimeOf = new Map<string, string>();
  for (let i = 0; i < allMedia.length; i += 90) {
    const chunk = allMedia.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT id, mime FROM media WHERE workspace_id = ? AND id IN (${chunk.map(() => "?").join(",")})`).bind(ctx.workspaceId, ...chunk).all<{ id: string; mime: string }>();
    for (const r of results) mimeOf.set(r.id, r.mime);
  }
  for (const [, v] of imported) if (!v.startsWith("ERR:")) mimeOf.set(v, "");
  // Fill mimes for freshly imported media.
  const fresh = [...imported.values()].filter((v) => !v.startsWith("ERR:"));
  if (fresh.length) {
    const { results } = await env.DB.prepare(`SELECT id, mime FROM media WHERE id IN (${fresh.map(() => "?").join(",")})`).bind(...fresh).all<{ id: string; mime: string }>();
    for (const r of results) mimeOf.set(r.id, r.mime);
  }

  const t = now();
  const status = opts.submit === false ? "draft" : "pending";
  const stmts: D1PreparedStatement[] = [];
  const results: { index: number; ok: boolean; post_id?: string; scheduled_at?: string | null; error?: string }[] = [];
  let slot = 0;
  items.forEach((it, index) => {
    try {
      const mediaIds = [...(it.media_ids ?? [])];
      for (const u of it.media_urls ?? []) {
        const v = imported.get(u)!;
        if (v.startsWith("ERR:")) throw new HttpError(400, v.slice(4));
        mediaIds.push(v);
      }
      for (const m of mediaIds) if (!mimeOf.has(m)) throw new HttpError(400, `Media ${m} not found (upload it first)`);
      if (it.cover_media_id && !mimeOf.has(it.cover_media_id)) throw new HttpError(400, `Cover ${it.cover_media_id} not found`);
      checkShape(it.kind, mediaIds.map((m) => mimeOf.get(m)!));
      const targets = (it.account_ids ? accts.filter((a) => it.account_ids!.includes(a.id)) : accts.filter((a) => a.brand_id === brandId && SUPPORTS[a.platform].includes(it.kind)));
      if (it.account_ids && targets.length !== new Set(it.account_ids).size) throw new HttpError(400, "Some account ids were not found");
      for (const a of targets) if (!SUPPORTS[a.platform].includes(it.kind)) throw new HttpError(400, `${a.platform} (${a.name}) can't publish a ${it.kind}`);
      const at = it.scheduled_at ? toMs(it.scheduled_at) : slots[slot++]?.at ?? null;
      const pid = id();
      stmts.push(env.DB.prepare("INSERT INTO posts (id, workspace_id, brand_id, kind, caption, status, scheduled_at, notes, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,'mcp',?,?)")
        .bind(pid, ctx.workspaceId, brandId, it.kind, it.caption ?? "", status, at, it.notes ?? null, t, t));
      mediaIds.forEach((m, i) => stmts.push(env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,?,'item')").bind(pid, m, i)));
      if (it.cover_media_id) stmts.push(env.DB.prepare("INSERT INTO post_media (post_id, media_id, position, role) VALUES (?,?,0,'cover')").bind(pid, it.cover_media_id));
      for (const a of targets) stmts.push(env.DB.prepare("INSERT INTO post_targets (id, post_id, account_id, options) VALUES (?,?,?,?)").bind(id(), pid, a.id, JSON.stringify(targetOptions(a.platform, it))));
      results.push({ index, ok: true, post_id: pid, scheduled_at: at ? new Date(at).toISOString() : null });
    } catch (e) {
      results.push({ index, ok: false, error: (e as Error).message });
    }
  });
  for (let i = 0; i < stmts.length; i += 400) await env.DB.batch(stmts.slice(i, i + 400));
  return { created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, status, results };
}

export async function approveBulk(env: Env, ctx: Ctx, ids: string[]) {
  if (ctx.via !== "session") throw new HttpError(403, "Only a person signed in to the app can approve posts");
  const list = ids.slice(0, 90);
  if (!list.length) return { approved: 0 };
  const ph = list.map(() => "?").join(",");
  const t = now();
  // Same rules as approvePost: has a time, has at least one account, not already approved/published.
  const [upd] = await env.DB.batch([
    env.DB.prepare(`UPDATE posts SET status = 'approved', approved_at = ?, approved_by = ?, updated_at = ?
      WHERE workspace_id = ? AND id IN (${ph}) AND status IN ('draft','pending') AND scheduled_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = posts.id)`).bind(t, ctx.userId, t, ctx.workspaceId, ...list),
    env.DB.prepare(`UPDATE post_targets SET status = 'queued', error = NULL, attempts = 0, next_attempt_at = 0, state = '{}'
      WHERE post_id IN (SELECT id FROM posts WHERE workspace_id = ? AND id IN (${ph}) AND status = 'approved' AND approved_at = ?) AND status != 'published'`).bind(ctx.workspaceId, ...list, t),
  ]);
  return { approved: upd.meta.changes ?? 0 };
}

// ---------- signed upload URLs (so Claude can PUT local files with curl) ----------

async function hmac(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createUploadUrls(env: Env, ctx: Ctx, files: { filename?: string }[]) {
  if (!files.length || files.length > 200) throw new HttpError(400, "Ask for 1 to 200 upload URLs at a time");
  const exp = now() + 6 * 3_600_000;
  const base = env.APP_URL.replace(/\/$/, "");
  return Promise.all(files.map(async (f) => {
    const mid = id();
    const sig = await hmac(env.ENC_KEY, `${mid}.${ctx.workspaceId}.${exp}`);
    const name = f.filename ? `?name=${encodeURIComponent(f.filename)}` : "";
    return { media_id: mid, filename: f.filename ?? null, upload_url: `${base}/u/${mid}.${ctx.workspaceId}.${exp}.${sig}${name}` };
  }));
}

/** PUT /u/<media>.<ws>.<exp>.<sig> with the file as the body and its Content-Type. */
export async function acceptSignedUpload(env: Env, token: string, body: ReadableStream | null, mime: string, size: number, filename?: string) {
  const [mid, ws, exp, sig] = token.split(".");
  if (!mid || !ws || !exp || !sig || Number(exp) < now()) throw new HttpError(403, "Upload link expired");
  if ((await hmac(env.ENC_KEY, `${mid}.${ws}.${exp}`)) !== sig) throw new HttpError(403, "Bad upload link");
  if (await env.DB.prepare("SELECT 1 FROM media WHERE id = ?").bind(mid).first()) throw new HttpError(409, "This upload link was already used");
  if (!body || !size) throw new HttpError(411, "Content-Length required");
  const ext = EXT[mime];
  if (!ext) throw new HttpError(415, `Unsupported file type ${mime}. Send Content-Type image/jpeg, image/png, video/mp4 or video/quicktime.`);
  const key = `${id(24)}.${ext}`;
  await env.MEDIA.put(key, body, { httpMetadata: { contentType: mime, cacheControl: "public, max-age=31536000, immutable" } });
  await env.DB.prepare("INSERT INTO media (id, workspace_id, r2_key, mime, size, filename, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(mid, ws, key, mime, size, filename ?? null, now()).run();
  return { media_id: mid, url: mediaUrl(env, key), mime, size };
}

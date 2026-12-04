import { Hono } from "hono";
import type { Env, HonoEnv } from "./env";
import { createApiToken, endSession, login, requireAuth, resolve, signup, startSession } from "./auth";
import { seal } from "./crypto";
import { handleMcp } from "./mcp";
import * as svc from "./posts";
import { consumeBatch, refreshTokens, runPublisher, type PublishJob } from "./publisher";
import { metaAuthUrl, metaExchange } from "./platforms/meta";
import { threadsAuthUrl, threadsExchange } from "./platforms/threads";
import { legalPage, parseSignedRequest } from "./legal";
import { HttpError, id, now } from "./util";

const app = new Hono<HonoEnv>();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as any);
  console.error(err);
  return c.json({ error: "Something went wrong" }, 500);
});

// ---------- auth ----------
app.post("/api/auth/signup", async (c) => {
  const b = await c.req.json<{ email: string; password: string; name?: string }>();
  const uid = await signup(c.env, b.email.trim(), b.password, b.name?.trim());
  await startSession(c, uid);
  return c.json({ ok: true });
});
app.post("/api/auth/login", async (c) => {
  const b = await c.req.json<{ email: string; password: string }>();
  await startSession(c, await login(c.env, b.email.trim(), b.password));
  return c.json({ ok: true });
});
app.post("/api/auth/logout", async (c) => { await endSession(c); return c.json({ ok: true }); });

// Everything below needs a signed-in user (or API token).
const api = new Hono<HonoEnv>();
api.use("*", requireAuth);

/** One round trip for first paint: who you are, brands, accounts, the next 6 weeks of posts. */
api.get("/bootstrap", async (c) => {
  const ctx = c.get("ctx");
  const from = now() - 7 * 86_400_000;
  const [me, brands, accounts, posts, counts] = await Promise.all([
    c.env.DB.prepare("SELECT u.id, u.email, u.name, w.id AS workspace_id, w.name AS workspace_name, w.plan, w.brand_limit FROM users u JOIN workspaces w ON w.id = ? WHERE u.id = ?").bind(ctx.workspaceId, ctx.userId).first(),
    svc.listBrands(c.env, ctx),
    svc.listAccounts(c.env, ctx),
    svc.listPosts(c.env, ctx, { from, to: now() + 42 * 86_400_000, limit: 500 }),
    c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM posts WHERE workspace_id = ? GROUP BY status").bind(ctx.workspaceId).all(),
  ]);
  return c.json({ me, brands, accounts, posts, counts: Object.fromEntries((counts.results as any[]).map((r) => [r.status, r.n])), signups_open: c.env.SIGNUPS_OPEN === "true" });
});

api.get("/brands", async (c) => c.json(await svc.listBrands(c.env, c.get("ctx"))));
api.post("/brands", async (c) => c.json({ id: await svc.createBrand(c.env, c.get("ctx"), await c.req.json()) }));
api.patch("/brands/:id", async (c) => { await svc.updateBrand(c.env, c.get("ctx"), c.req.param("id"), await c.req.json()); return c.json({ ok: true }); });
api.get("/brands/:id/slots", async (c) => c.json(await svc.nextSlots(c.env, c.get("ctx"), c.req.param("id"), Number(c.req.query("count") ?? 7))));

api.get("/accounts", async (c) => c.json(await svc.listAccounts(c.env, c.get("ctx"))));
api.patch("/accounts/:id", async (c) => {
  const { brand_id } = await c.req.json<{ brand_id: string | null }>();
  const ctx = c.get("ctx");
  if (brand_id && !(await c.env.DB.prepare("SELECT 1 FROM brands WHERE id = ? AND workspace_id = ?").bind(brand_id, ctx.workspaceId).first())) throw new HttpError(404, "Brand not found");
  await c.env.DB.prepare("UPDATE accounts SET brand_id = ? WHERE id = ? AND workspace_id = ?").bind(brand_id, c.req.param("id"), ctx.workspaceId).run();
  return c.json({ ok: true });
});
api.delete("/accounts/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM accounts WHERE id = ? AND workspace_id = ?").bind(c.req.param("id"), c.get("ctx").workspaceId).run();
  return c.json({ ok: true });
});

api.get("/media", async (c) => c.json(await svc.listMedia(c.env, c.get("ctx"), Number(c.req.query("limit") ?? 60))));
/** Raw body upload, streamed straight to R2. */
api.put("/media", async (c) => {
  const size = Number(c.req.header("content-length") ?? 0);
  if (!size || !c.req.raw.body) throw new HttpError(411, "Content-Length required");
  const mime = (c.req.header("content-type") ?? "").split(";")[0];
  const filename = decodeURIComponent(c.req.header("x-filename") ?? "") || undefined;
  const dims = { width: Number(c.req.header("x-width")) || undefined, height: Number(c.req.header("x-height")) || undefined };
  return c.json(await svc.storeMedia(c.env, c.get("ctx"), c.req.raw.body, mime, size, filename, dims));
});
api.post("/media/import", async (c) => { const b = await c.req.json<{ url: string }>(); return c.json(await svc.importMediaFromUrl(c.env, c.get("ctx"), b.url)); });

api.get("/posts", async (c) => {
  const q = c.req.query();
  return c.json(await svc.listPosts(c.env, c.get("ctx"), { from: q.from ? Number(q.from) : undefined, to: q.to ? Number(q.to) : undefined, status: q.status, brand_id: q.brand_id }));
});
api.post("/posts", async (c) => c.json(await svc.createPost(c.env, c.get("ctx"), { ...(await c.req.json()), source: "app" })));
api.get("/posts/:id", async (c) => c.json(await svc.getPost(c.env, c.get("ctx"), c.req.param("id"))));
api.patch("/posts/:id", async (c) => c.json(await svc.updatePost(c.env, c.get("ctx"), c.req.param("id"), await c.req.json())));
api.delete("/posts/:id", async (c) => { await svc.deletePost(c.env, c.get("ctx"), c.req.param("id")); return c.json({ ok: true }); });
api.post("/posts/:id/submit", async (c) => c.json(await svc.submitPost(c.env, c.get("ctx"), c.req.param("id"))));
api.post("/posts/approve-bulk", async (c) => { const { ids } = await c.req.json<{ ids: string[] }>(); return c.json(await svc.approveBulk(c.env, c.get("ctx"), ids ?? [])); });
api.post("/posts/:id/approve", async (c) => c.json(await svc.approvePost(c.env, c.get("ctx"), c.req.param("id"))));
api.post("/posts/:id/unapprove", async (c) => c.json(await svc.unapprovePost(c.env, c.get("ctx"), c.req.param("id"))));

api.get("/tokens", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name, prefix, created_at, last_used_at FROM api_tokens WHERE workspace_id = ? ORDER BY created_at DESC").bind(c.get("ctx").workspaceId).all();
  return c.json(results);
});
api.post("/tokens", async (c) => {
  const ctx = c.get("ctx");
  if (ctx.via !== "session") throw new HttpError(403, "Create tokens from the app");
  const { name } = await c.req.json<{ name?: string }>();
  const t = await createApiToken(c.env, ctx, name?.trim() || "Claude");
  return c.json({ ...t, mcp_url: `${c.env.APP_URL.replace(/\/$/, "")}/mcp/${t.token}` });
});
api.delete("/tokens/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?").bind(c.req.param("id"), c.get("ctx").workspaceId).run();
  return c.json({ ok: true });
});

app.route("/api", api);

// ---------- OAuth: connect accounts ----------
async function newState(c: any, platform: string) {
  const ctx = await resolve(c);
  if (!ctx || ctx.via !== "session") throw new HttpError(401, "Sign in first");
  const state = id(24);
  await c.env.DB.prepare("INSERT INTO oauth_states (state, workspace_id, user_id, brand_id, platform, created_at) VALUES (?,?,?,?,?,?)")
    .bind(state, ctx.workspaceId, ctx.userId, c.req.query("brand_id") ?? null, platform, now()).run();
  return state;
}
async function takeState(env: Env, state: string | undefined, platform: string) {
  if (!state) throw new HttpError(400, "Missing state");
  const s = await env.DB.prepare("DELETE FROM oauth_states WHERE state = ? AND platform = ? AND created_at > ? RETURNING workspace_id, user_id, brand_id")
    .bind(state, platform, now() - 3_600_000).first<{ workspace_id: string; user_id: string; brand_id: string | null }>();
  if (!s) throw new HttpError(400, "This connect link expired. Try again.");
  return s;
}
async function upsertAccounts(env: Env, ws: string, brandId: string | null, accounts: { platform: string; external_id: string; name: string; username?: string; avatar_url?: string; token: string; expires_at?: number; meta: object }[]) {
  const stmts = [];
  for (const a of accounts) {
    stmts.push(env.DB.prepare(
      `INSERT INTO accounts (id, workspace_id, brand_id, platform, external_id, name, username, avatar_url, token_enc, token_expires_at, status, meta, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'ok', ?, ?)
       ON CONFLICT (workspace_id, platform, external_id) DO UPDATE SET
         name = excluded.name, username = excluded.username, avatar_url = excluded.avatar_url, token_enc = excluded.token_enc,
         token_expires_at = excluded.token_expires_at, status = 'ok', meta = excluded.meta, brand_id = COALESCE(accounts.brand_id, excluded.brand_id)`,
    ).bind(id(), ws, brandId, a.platform, a.external_id, a.name, a.username ?? null, a.avatar_url ?? null, await seal(env.ENC_KEY, a.token), a.expires_at ?? null, JSON.stringify(a.meta), now()));
  }
  if (stmts.length) await env.DB.batch(stmts);
}

app.get("/oauth/meta/start", async (c) => {
  if (!c.env.META_APP_ID) throw new HttpError(500, "META_APP_ID isn't set yet");
  return c.redirect(metaAuthUrl(c.env, await newState(c, "meta")));
});
app.get("/oauth/meta/callback", async (c) => {
  const s = await takeState(c.env, c.req.query("state"), "meta");
  if (c.req.query("error")) return c.redirect(`/accounts?error=${encodeURIComponent(c.req.query("error_description") ?? "Cancelled")}`);
  const found = await metaExchange(c.env, c.req.query("code")!);
  await upsertAccounts(c.env, s.workspace_id, s.brand_id, found);
  return c.redirect(`/accounts?connected=${found.length}`);
});
app.get("/oauth/threads/start", async (c) => {
  if (!c.env.THREADS_APP_ID) throw new HttpError(500, "THREADS_APP_ID isn't set yet");
  return c.redirect(threadsAuthUrl(c.env, await newState(c, "threads")));
});
app.get("/oauth/threads/callback", async (c) => {
  const s = await takeState(c.env, c.req.query("state"), "threads");
  if (c.req.query("error")) return c.redirect(`/accounts?error=${encodeURIComponent(c.req.query("error_description") ?? "Cancelled")}`);
  const acct = await threadsExchange(c.env, c.req.query("code")!);
  await upsertAccounts(c.env, s.workspace_id, s.brand_id, [acct]);
  return c.redirect("/accounts?connected=1");
});

// ---------- public media (platforms fetch from here) ----------
app.get("/m/:key", async (c) => {
  const key = c.req.param("key");
  const range = c.req.header("range");
  const obj = await c.env.MEDIA.get(key, range ? { range: c.req.raw.headers } : undefined);
  if (!obj) return c.text("Not found", 404);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set("etag", obj.httpEtag);
  h.set("accept-ranges", "bytes");
  if (range && "range" in obj && obj.range) {
    const r = obj.range as { offset: number; length: number };
    h.set("content-range", `bytes ${r.offset}-${r.offset + r.length - 1}/${obj.size}`);
    h.set("content-length", String(r.length));
    return new Response((obj as R2ObjectBody).body, { status: 206, headers: h });
  }
  h.set("content-length", String(obj.size));
  return new Response((obj as R2ObjectBody).body, { headers: h });
});

// Signed one-time upload URL (handed out by the MCP create_upload_urls tool).
app.put("/u/:token", async (c) => {
  const mime = (c.req.header("content-type") ?? "").split(";")[0];
  return c.json(await svc.acceptSignedUpload(c.env, c.req.param("token"), c.req.raw.body, mime, Number(c.req.header("content-length") ?? 0), c.req.query("name")));
});

// ---------- MCP ----------
const mcp = async (c: any, pathToken?: string) => {
  if (c.req.method === "GET") return c.text("Use POST", 405, { Allow: "POST" });
  if (c.req.method === "DELETE") return c.body(null, 204);
  const ctx = await resolve(c, pathToken);
  if (!ctx) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized. Create a token under Settings." } }, 401);
  const r = await handleMcp(c.env, ctx, await c.req.json().catch(() => null));
  return r.json ? c.json(r.json, r.status) : c.body(null, r.status);
};
app.all("/mcp", (c) => mcp(c));
app.all("/mcp/:token", (c) => mcp(c, c.req.param("token")));

// ---------- legal (needed for Meta App Review) ----------
app.get("/legal/:page", (c) => {
  const html = legalPage(c.req.param("page"), c.env);
  return html ? c.html(html) : c.text("Not found", 404);
});
app.post("/legal/data-deletion", async (c) => {
  const form = await c.req.parseBody();
  const data = await parseSignedRequest(String(form.signed_request ?? ""), c.env.META_APP_SECRET);
  if (!data) return c.json({ error: "bad signed_request" }, 400);
  const code = id(12);
  return c.json({ url: `${c.env.APP_URL.replace(/\/$/, "")}/legal/data-deletion?code=${code}`, confirmation_code: code });
});

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runPublisher(env));
    const d = new Date(event.scheduledTime);
    if (d.getUTCHours() === 11 && d.getUTCMinutes() === 0) ctx.waitUntil(refreshTokens(env));
  },
  async queue(batch: MessageBatch<PublishJob>, env: Env) {
    await consumeBatch(batch, env);
  },
} satisfies ExportedHandler<Env, PublishJob>;

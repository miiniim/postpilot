import type { Context, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Ctx, Env, HonoEnv } from "./env";
import { hashPassword, verifyPassword } from "./crypto";
import { HttpError, id, now, sha256, token } from "./util";

const COOKIE = "pp_s";
const SESSION_TTL = 1000 * 60 * 60 * 24 * 60; // 60 days

export async function signup(env: Env, email: string, password: string, name?: string) {
  if (!email.includes("@") || password.length < 8) throw new HttpError(400, "Email and an 8+ character password are required");
  const existing = await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
  if (existing) throw new HttpError(409, "That email already has an account");
  const userCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
  // First user can always sign up (that's the owner). After that, only if signups are open.
  if ((userCount?.n ?? 0) > 0 && env.SIGNUPS_OPEN !== "true") throw new HttpError(403, "Signups are closed");
  const userId = id();
  const wsId = id();
  const t = now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)").bind(userId, email, name ?? null, await hashPassword(password), t),
    env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?,?,?)").bind(wsId, name ? `${name}'s workspace` : "My workspace", t),
    env.DB.prepare("INSERT INTO members (workspace_id, user_id, role) VALUES (?,?, 'owner')").bind(wsId, userId),
  ]);
  return userId;
}

export async function login(env: Env, email: string, password: string) {
  const u = await env.DB.prepare("SELECT id, password_hash FROM users WHERE email = ?").bind(email).first<{ id: string; password_hash: string }>();
  if (!u || !(await verifyPassword(password, u.password_hash))) throw new HttpError(401, "Wrong email or password");
  return u.id;
}

export async function startSession(c: Context<HonoEnv>, userId: string) {
  const raw = token();
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?,?,?)").bind(await sha256(raw), userId, now() + SESSION_TTL).run();
  setCookie(c, COOKIE, raw, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL / 1000,
  });
}

export async function endSession(c: Context<HonoEnv>) {
  const raw = getCookie(c, COOKIE);
  if (raw) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(raw)).run();
  deleteCookie(c, COOKIE, { path: "/" });
}

async function workspaceFor(env: Env, userId: string) {
  const m = await env.DB.prepare("SELECT workspace_id FROM members WHERE user_id = ? LIMIT 1").bind(userId).first<{ workspace_id: string }>();
  if (!m) throw new HttpError(403, "No workspace");
  return m.workspace_id;
}

/** Resolve the caller from a session cookie or an API token (Bearer or /mcp/<token>). */
export async function resolve(c: Context<HonoEnv>, pathToken?: string): Promise<Ctx | null> {
  const env = c.env;
  const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || pathToken;
  if (bearer?.startsWith("pp_")) {
    const h = await sha256(bearer);
    const t = await env.DB.prepare("SELECT id, user_id, workspace_id, last_used_at FROM api_tokens WHERE token_hash = ?").bind(h).first<{ id: string; user_id: string; workspace_id: string; last_used_at: number | null }>();
    if (!t) return null;
    if (!t.last_used_at || now() - t.last_used_at > 60_000) {
      c.executionCtx.waitUntil(env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(now(), t.id).run());
    }
    return { userId: t.user_id, workspaceId: t.workspace_id, via: "token" };
  }
  const raw = getCookie(c, COOKIE);
  if (!raw) return null;
  const s = await env.DB.prepare(
    "SELECT s.user_id, m.workspace_id FROM sessions s JOIN members m ON m.user_id = s.user_id WHERE s.id = ? AND s.expires_at > ? LIMIT 1",
  ).bind(await sha256(raw), now()).first<{ user_id: string; workspace_id: string }>();
  return s ? { userId: s.user_id, workspaceId: s.workspace_id, via: "session" } : null;
}

export async function requireAuth(c: Context<HonoEnv>, next: Next) {
  const ctx = await resolve(c);
  if (!ctx) return c.json({ error: "Not signed in" }, 401);
  c.set("ctx", ctx);
  await next();
}

export async function createApiToken(env: Env, ctx: Ctx, name: string) {
  const raw = `pp_${token(24)}`;
  const tid = id();
  await env.DB.prepare("INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, prefix, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(tid, ctx.workspaceId, ctx.userId, name, await sha256(raw), raw.slice(0, 7), now()).run();
  return { id: tid, token: raw };
}

export { workspaceFor };

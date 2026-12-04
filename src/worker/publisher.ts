import type { Env } from "./env";
import { open, seal } from "./crypto";
import { mediaUrl } from "./posts";
import { now, parseJSON } from "./util";
import { PlatformError } from "./platforms/graph";
import { publishFacebook, publishInstagram, type PublishCtx, type StepResult } from "./platforms/meta";
import { publishThreads, threadsRefresh } from "./platforms/threads";

const MAX_ATTEMPTS = 6;
const MAX_POLLS = 80; // ~40+ minutes of waiting on video processing
const LEASE_MS = 10 * 60_000;

export interface PublishJob { target_id: string; lease: number }

/**
 * Dispatcher. Runs every minute from the cron trigger and is the single source of truth:
 * - moves approved, due posts to "publishing"
 * - hands every ready target to the queue as its own job (parallel, isolated per post)
 * - anything whose job got lost is picked up again once its lease expires
 * Without a queue binding (local dev) it runs the jobs inline.
 */
export async function runPublisher(env: Env) {
  const t = now();
  // Only approved posts ever get here.
  await env.DB.prepare("UPDATE posts SET status = 'publishing', updated_at = ? WHERE status = 'approved' AND scheduled_at IS NOT NULL AND scheduled_at <= ?").bind(t, t).run();

  // Ready targets, oldest first. Lease them in the same statement so overlapping runs never dispatch twice.
  const lease = t + LEASE_MS;
  const { results } = await env.DB.prepare(
    `UPDATE post_targets SET next_attempt_at = ?
      WHERE id IN (
        SELECT t.id FROM post_targets t JOIN posts p ON p.id = t.post_id
         WHERE p.status = 'publishing' AND t.status IN ('queued','processing') AND t.next_attempt_at <= ?
         ORDER BY p.scheduled_at LIMIT ?)
      RETURNING id`,
  ).bind(lease, t, env.PUBLISH_QUEUE ? 500 : Number(env.TARGETS_PER_TICK ?? 6)).all<{ id: string }>();

  const jobs: PublishJob[] = results.map((r) => ({ target_id: r.id, lease }));
  if (env.PUBLISH_QUEUE) {
    for (let i = 0; i < jobs.length; i += 100) await env.PUBLISH_QUEUE.sendBatch(jobs.slice(i, i + 100).map((body) => ({ body })));
  } else {
    for (const j of jobs) await runJob(env, j).catch((e) => console.error("job crashed", j.target_id, e));
  }

  // Close out posts whose targets are all finished.
  const { results: done } = await env.DB.prepare(
    "SELECT p.id FROM posts p WHERE p.status = 'publishing' AND NOT EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = p.id AND t.status IN ('queued','processing')) LIMIT 100",
  ).all<{ id: string }>();
  for (const p of done) await finalize(env, p.id);
}

/** Queue consumer: one job per message. Never throws for platform errors; those are recorded on the target. */
export async function consumeBatch(batch: MessageBatch<PublishJob>, env: Env) {
  await Promise.all(batch.messages.map(async (m) => {
    try {
      await runJob(env, m.body);
      m.ack();
    } catch (e) {
      console.error("job crashed", m.body.target_id, e);
      m.retry({ delaySeconds: 30 }); // infra hiccup (DB etc). Lease expiry is the backstop.
    }
  }));
}

export async function runJob(env: Env, job: PublishJob) {
  const row = await env.DB.prepare(
    `SELECT t.id, t.post_id, t.options, t.state, t.attempts, t.status AS tstatus, t.next_attempt_at,
            p.kind, p.caption, p.status AS pstatus,
            a.id AS account_id, a.platform, a.external_id, a.token_enc
       FROM post_targets t
       JOIN posts p ON p.id = t.post_id
       JOIN accounts a ON a.id = t.account_id
      WHERE t.id = ?`,
  ).bind(job.target_id).first<any>();
  // Stale or duplicate job: someone else holds the lease, or it's already finished.
  if (!row || row.next_attempt_at !== job.lease || row.pstatus !== "publishing" || !["queued", "processing"].includes(row.tstatus)) return;

  const { results: media } = await env.DB.prepare(
    "SELECT m.r2_key, m.mime, pm.role FROM post_media pm JOIN media m ON m.id = pm.media_id WHERE pm.post_id = ? ORDER BY pm.position",
  ).bind(row.post_id).all<{ r2_key: string; mime: string; role: string }>();

  const state = parseJSON<Record<string, any>>(row.state, {});
  const cover = media.find((m) => m.role === "cover");
  const ctx: PublishCtx = {
    env,
    token: await open(env.ENC_KEY, row.token_enc),
    externalId: row.external_id,
    kind: row.kind,
    caption: row.caption,
    media: media.filter((m) => m.role === "item").map((m) => ({ url: mediaUrl(env, m.r2_key), mime: m.mime })),
    coverUrl: cover ? mediaUrl(env, cover.r2_key) : undefined,
    options: parseJSON(row.options, {}),
    state,
    // Save progress before any call that makes something public, so a retry can tell it already happened.
    persist: async () => { await env.DB.prepare("UPDATE post_targets SET state = ? WHERE id = ?").bind(JSON.stringify(state), row.id).run(); },
  };

  let result: StepResult;
  try {
    result = row.platform === "instagram" ? await publishInstagram(ctx)
      : row.platform === "facebook" ? await publishFacebook(ctx)
      : row.platform === "threads" ? await publishThreads(ctx)
      : (() => { throw new PlatformError(`Unknown platform ${row.platform}`, false); })();
  } catch (err) {
    const e = err instanceof PlatformError ? err : new PlatformError(String((err as Error)?.message ?? err), true);
    const attempts = row.attempts + 1;
    const giveUp = !e.retryable || attempts >= MAX_ATTEMPTS;
    const stmts = [
      env.DB.prepare("UPDATE post_targets SET status = ?, error = ?, attempts = ?, state = ?, next_attempt_at = ? WHERE id = ?")
        .bind(giveUp ? "failed" : "queued", e.message.slice(0, 500), attempts, JSON.stringify(ctx.state), now() + 60_000 * 2 ** (attempts - 1), row.id),
    ];
    if (e.needsReauth) stmts.push(env.DB.prepare("UPDATE accounts SET status = 'reauth' WHERE id = ?").bind(row.account_id));
    await env.DB.batch(stmts);
    return;
  }

  if (result.done) {
    await env.DB.prepare("UPDATE post_targets SET status = 'published', remote_id = ?, permalink = ?, error = NULL, state = ? WHERE id = ?")
      .bind(result.remote_id, result.permalink ?? null, JSON.stringify(ctx.state), row.id).run();
  } else {
    const polls = (result.state.polls ?? 0) + 1;
    result.state.polls = polls;
    const failed = polls > MAX_POLLS;
    await env.DB.prepare("UPDATE post_targets SET status = ?, state = ?, error = ?, next_attempt_at = ? WHERE id = ?")
      .bind(failed ? "failed" : "processing", JSON.stringify(result.state), failed ? "Timed out waiting for the platform to process the video" : null, now() + result.retryInMs, row.id).run();
  }
}

async function finalize(env: Env, postId: string) {
  const { results } = await env.DB.prepare("SELECT status FROM post_targets WHERE post_id = ?").bind(postId).all<{ status: string }>();
  if (results.some((r) => r.status === "queued" || r.status === "processing")) return;
  if (!results.length) {
    await env.DB.prepare("UPDATE posts SET status = 'failed', updated_at = ? WHERE id = ?").bind(now(), postId).run();
    return;
  }
  const ok = results.filter((r) => r.status === "published").length;
  const status = ok === results.length ? "published" : ok === 0 ? "failed" : "partial";
  await env.DB.prepare("UPDATE posts SET status = ?, published_at = CASE WHEN ? > 0 THEN ? ELSE published_at END, updated_at = ? WHERE id = ? AND status = 'publishing'")
    .bind(status, ok, now(), now(), postId).run();
}

/** Daily: refresh Threads tokens that expire within 10 days. */
export async function refreshTokens(env: Env) {
  const { results } = await env.DB.prepare("SELECT id, token_enc FROM accounts WHERE platform = 'threads' AND token_expires_at IS NOT NULL AND token_expires_at < ?")
    .bind(now() + 10 * 86_400_000).all<{ id: string; token_enc: string }>();
  for (const a of results) {
    try {
      const r = await threadsRefresh(await open(env.ENC_KEY, a.token_enc));
      await env.DB.prepare("UPDATE accounts SET token_enc = ?, token_expires_at = ?, status = 'ok' WHERE id = ?").bind(await seal(env.ENC_KEY, r.token), r.expires_at, a.id).run();
    } catch (e) {
      console.error("threads refresh failed", a.id, e);
      await env.DB.prepare("UPDATE accounts SET status = 'reauth' WHERE id = ?").bind(a.id).run();
    }
  }
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()).run();
  await env.DB.prepare("DELETE FROM oauth_states WHERE created_at < ?").bind(now() - 3_600_000).run();
}

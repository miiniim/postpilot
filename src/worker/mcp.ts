/**
 * Stateless MCP server over Streamable HTTP (JSON responses, no SSE needed).
 * Auth: API token as `Authorization: Bearer df_...` or in the path `/mcp/df_...`
 * (the path form works with connectors that only take a URL).
 *
 * Claude can draft, edit, schedule and submit posts for approval.
 * Claude cannot approve: only a person signed in to the app can.
 */
import type { Ctx, Env } from "./env";
import * as svc from "./posts";
import { HttpError } from "./util";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Tool = { name: string; description: string; inputSchema: any; run: (env: Env, ctx: Ctx, a: any) => Promise<unknown> };

const str = (description: string) => ({ type: "string", description });
const when = { description: "When to publish. ISO 8601 with offset (e.g. 2026-12-08T08:00:00-08:00) or unix ms.", type: ["string", "number", "null"] };

const TOOLS: Tool[] = [
  {
    name: "list_brands",
    description: "List the brands in this workspace with their time zone, posting slots and connected social accounts. Start here to get brand_id and account ids.",
    inputSchema: { type: "object", properties: {} },
    run: async (env, ctx) => {
      const [brands, accounts] = await Promise.all([svc.listBrands(env, ctx), svc.listAccounts(env, ctx)]);
      return brands.map((b) => ({ ...b, accounts: accounts.filter((a: any) => a.brand_id === b.id) }));
    },
  },
  {
    name: "next_open_slots",
    description: "Next free posting times for a brand, based on its weekday/weekend slots (e.g. weekdays 8:00 AM Pacific) and what is already scheduled.",
    inputSchema: { type: "object", properties: { brand_id: str("Brand id"), count: { type: "number", description: "How many slots (default 7)" } }, required: ["brand_id"] },
    run: (env, ctx, a) => svc.nextSlots(env, ctx, a.brand_id, a.count ?? 7),
  },
  {
    name: "import_media",
    description: "Download an image (JPEG/PNG) or video (MP4/MOV) from a public https URL into the media library. Returns a media id to use in create_post.",
    inputSchema: { type: "object", properties: { url: str("Public https URL of the file"), filename: str("Optional file name") }, required: ["url"] },
    run: (env, ctx, a) => svc.importMediaFromUrl(env, ctx, a.url, a.filename),
  },
  {
    name: "create_upload_urls",
    description:
      "Get one-time upload URLs for local files (valid 6 hours). Upload each with: curl -X PUT -H 'Content-Type: image/jpeg' --data-binary @file.jpg '<upload_url>' " +
      "(use video/mp4 for MP4, video/quicktime for MOV, image/png for PNG). The returned media_id is usable in create_post / schedule_batch once the upload finishes. Max 100 MB per file.",
    inputSchema: { type: "object", properties: { files: { type: "array", items: { type: "object", properties: { filename: { type: "string" } } }, description: "One entry per file" } }, required: ["files"] },
    run: (env, ctx, a) => svc.createUploadUrls(env, ctx, a.files ?? []),
  },
  {
    name: "schedule_batch",
    description:
      "Create up to 120 posts for one brand in a single call (e.g. a whole month). Each post: kind, caption, media_ids (or media_urls to import from https), optional scheduled_at, cover_media_id, trial, notes, account_ids. " +
      "Posts without scheduled_at are placed into the brand's next open slots in order (weekdays 8 AM Pacific by default). All posts go to the approval queue; nothing publishes until approved in the app. Returns per-post results.",
    inputSchema: {
      type: "object",
      properties: {
        brand_id: str("Brand id"),
        submit: { type: "boolean", description: "Send to approval queue (default true). false keeps them as drafts." },
        posts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: svc.KINDS },
              caption: { type: "string" },
              media_ids: { type: "array", items: { type: "string" } },
              media_urls: { type: "array", items: { type: "string" } },
              cover_media_id: { type: "string" },
              account_ids: { type: "array", items: { type: "string" } },
              scheduled_at: when,
              trial: { type: "boolean" },
              notes: { type: "string" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["brand_id", "posts"],
    },
    run: (env, ctx, a) => svc.createPostsBulk(env, ctx, a.brand_id, a.posts, { submit: a.submit }),
  },
  {
    name: "list_media",
    description: "Recent files in the media library (newest first).",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    run: (env, ctx, a) => svc.listMedia(env, ctx, a.limit ?? 30),
  },
  {
    name: "create_post",
    description:
      "Create a post draft for a brand. kind: photo (1 image), carousel (2-20 images/videos), reel (1 video; Instagram reels go out as Trial Reels unless trial=false), story (1 image/video, Instagram), text (Facebook/Threads). " +
      "If account_ids is omitted, every connected account of the brand that supports the kind is targeted. Set submit=true to send it straight to the approval queue.",
    inputSchema: {
      type: "object",
      properties: {
        brand_id: str("Brand id"),
        kind: { type: "string", enum: svc.KINDS },
        caption: str("Caption / post text, including hashtags"),
        media_ids: { type: "array", items: { type: "string" }, description: "Media ids in display order" },
        cover_media_id: str("Optional cover image for a reel"),
        account_ids: { type: "array", items: { type: "string" } },
        scheduled_at: when,
        trial: { type: "boolean", description: "Instagram reels only. Default true (Trial Reel)." },
        notes: str("Internal notes for the approver"),
        submit: { type: "boolean", description: "Send to approval queue right away (default true)" },
      },
      required: ["brand_id", "kind"],
    },
    run: async (env, ctx, a) => {
      const { submit = true, ...input } = a;
      const p = await svc.createPost(env, ctx, { ...input, source: "mcp" });
      return submit ? svc.submitPost(env, ctx, p.id) : p;
    },
  },
  {
    name: "update_post",
    description: "Edit a post that hasn't published yet. Changing the content of an approved post sends it back for approval; changing only the time does not.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: str("Post id"),
        kind: { type: "string", enum: svc.KINDS },
        caption: { type: "string" },
        media_ids: { type: "array", items: { type: "string" } },
        cover_media_id: { type: ["string", "null"] },
        account_ids: { type: "array", items: { type: "string" } },
        scheduled_at: when,
        trial: { type: "boolean" },
        notes: { type: ["string", "null"] },
      },
      required: ["post_id"],
    },
    run: (env, ctx, a) => { const { post_id, ...patch } = a; return svc.updatePost(env, ctx, post_id, patch); },
  },
  {
    name: "submit_for_approval",
    description: "Move a draft into the approval queue.",
    inputSchema: { type: "object", properties: { post_id: str("Post id") }, required: ["post_id"] },
    run: (env, ctx, a) => svc.submitPost(env, ctx, a.post_id),
  },
  {
    name: "list_posts",
    description: "List posts, optionally filtered by brand, status (draft, pending, approved, publishing, published, partial, failed; comma-separate several) and a time window.",
    inputSchema: {
      type: "object",
      properties: { brand_id: { type: "string" }, status: { type: "string" }, from: when, to: when, limit: { type: "number" } },
    },
    run: (env, ctx, a) => svc.listPosts(env, ctx, {
      brand_id: a.brand_id, status: a.status, limit: a.limit,
      from: a.from ? (typeof a.from === "number" ? a.from : Date.parse(a.from)) : undefined,
      to: a.to ? (typeof a.to === "number" ? a.to : Date.parse(a.to)) : undefined,
    }),
  },
  {
    name: "get_post",
    description: "Get one post with its media, targets, publish status and permalinks.",
    inputSchema: { type: "object", properties: { post_id: str("Post id") }, required: ["post_id"] },
    run: (env, ctx, a) => svc.getPost(env, ctx, a.post_id),
  },
  {
    name: "delete_post",
    description: "Delete a post that hasn't started publishing. Does not delete anything already live on a platform.",
    inputSchema: { type: "object", properties: { post_id: str("Post id") }, required: ["post_id"] },
    run: async (env, ctx, a) => { await svc.deletePost(env, ctx, a.post_id); return { deleted: a.post_id }; },
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

function rpcResult(id: unknown, result: unknown) { return { jsonrpc: "2.0", id, result }; }
function rpcError(id: unknown, code: number, message: string) { return { jsonrpc: "2.0", id, error: { code, message } }; }

export async function handleMcp(env: Env, ctx: Ctx, body: any): Promise<{ status: number; json?: unknown; headers?: Record<string, string> }> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleOne(env, ctx, m)))).filter(Boolean);
    return out.length ? { status: 200, json: out } : { status: 202 };
  }
  const r = await handleOne(env, ctx, body);
  return r ? { status: 200, json: r } : { status: 202 };
}

async function handleOne(env: Env, ctx: Ctx, msg: any) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id ?? null, -32600, "Invalid request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  const p = msg.params ?? {};
  switch (msg.method) {
    case "initialize":
      return rpcResult(msg.id, {
        protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "drippfeed", version: "0.1.0" },
        instructions: "Drippfeed schedules social posts. Call list_brands first. Posts you create land in the approval queue; a person approves them in the app before anything publishes.",
      });
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = byName.get(p.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool ${p.name}`);
      try {
        const out = await tool.run(env, ctx, p.arguments ?? {});
        return rpcResult(msg.id, { content: [{ type: "text", text: JSON.stringify(out, null, 1) }], structuredContent: Array.isArray(out) ? { items: out } : (out as object) ?? {} });
      } catch (e) {
        const message = e instanceof HttpError ? e.message : `Error: ${(e as Error).message}`;
        return rpcResult(msg.id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

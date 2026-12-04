import { useEffect, useState } from "preact/hooks";
import { api } from "./api";

export type Platform = "instagram" | "facebook" | "threads";
export interface Brand { id: string; name: string; color: string; timezone: string; slots: { weekday?: string[]; weekend?: string[] } }
export interface Account { id: string; brand_id: string | null; platform: Platform; name: string; username?: string; avatar_url?: string; status: string }
export interface Media { id: string; url: string; mime: string; width?: number; height?: number }
export interface Target { id: string; account_id: string; platform: Platform; name: string; username?: string; status: string; options: any; permalink?: string; error?: string }
export interface Post {
  id: string; brand_id: string; kind: string; caption: string; status: string; scheduled_at: number | null; notes?: string; source: string;
  media: Media[]; cover: { id: string; url: string } | null; targets: Target[]; updated_at: number;
}
export interface State {
  ready: boolean; authed: boolean; me?: any; brands: Brand[]; accounts: Account[]; posts: Record<string, Post>; counts: Record<string, number>; signups_open?: boolean;
  toast?: { text: string; kind?: "error" | "ok" } | null;
}

let state: State = { ready: false, authed: false, brands: [], accounts: [], posts: {}, counts: {} };
const subs = new Set<() => void>();

export const get = () => state;
export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  subs.forEach((f) => f());
}
export function useStore() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return state;
}

export async function bootstrap() {
  try {
    const d = await api("/bootstrap");
    set({ ready: true, authed: true, me: d.me, brands: d.brands, accounts: d.accounts, counts: d.counts, signups_open: d.signups_open, posts: Object.fromEntries(d.posts.map((p: Post) => [p.id, p])) });
  } catch {
    set({ ready: true, authed: false });
  }
}

export function upsertPost(p: Post) { set((s) => ({ posts: { ...s.posts, [p.id]: p } })); }
export function removePost(id: string) { set((s) => { const posts = { ...s.posts }; delete posts[id]; return { posts }; }); }

let toastTimer: any;
export function toast(text: string, kind: "error" | "ok" = "ok") {
  set({ toast: { text, kind } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), kind === "error" ? 6000 : 2500);
}

/** Run an action optimistically; roll back and show the error if the server says no. */
export async function optimistic(postId: string, patch: Partial<Post>, call: () => Promise<Post>) {
  const before = state.posts[postId];
  if (before) upsertPost({ ...before, ...patch });
  try {
    const p = await call();
    upsertPost(p);
    return p;
  } catch (e) {
    if (before) upsertPost(before);
    toast((e as Error).message, "error");
    throw e;
  }
}

// ---- tiny router ----
export function navigate(path: string) {
  if (location.pathname + location.search === path) return;
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function useRoute() {
  const [path, setPath] = useState(location.pathname + location.search);
  useEffect(() => {
    const f = () => setPath(location.pathname + location.search);
    addEventListener("popstate", f);
    return () => removeEventListener("popstate", f);
  }, []);
  return path;
}

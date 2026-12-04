import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, readDims, upload } from "./api";
import { get, optimistic, removePost, toast, upsertPost, useStore, type Media, type Post } from "./store";
import { fmtFull, hhmm, localDate, zonedToUtc } from "./fmt";
import { Icon, PlatformIcon } from "./icons";

const SUPPORTS: Record<string, string[]> = {
  instagram: ["photo", "carousel", "reel", "story"],
  facebook: ["photo", "carousel", "reel", "text"],
  threads: ["photo", "carousel", "reel", "text"],
};
const LIMITS: Record<string, number> = { instagram: 2200, facebook: 63206, threads: 500 };

type Item = Media & { uploading?: number; localUrl?: string; error?: string };

export function Composer({ post, defaults, onClose }: { post?: Post; defaults?: { date?: string; brand_id?: string }; onClose: () => void }) {
  const s = useStore();
  const [brandId, setBrandId] = useState(post?.brand_id ?? defaults?.brand_id ?? s.brands[0]?.id ?? "");
  const brand = s.brands.find((b) => b.id === brandId);
  const tz = brand?.timezone ?? "America/Los_Angeles";
  const [items, setItems] = useState<Item[]>(post?.media ?? []);
  const [cover, setCover] = useState<Item | null>(post?.cover ? { ...post.cover, mime: "image/jpeg" } : null);
  const [caption, setCaption] = useState(post?.caption ?? "");
  const [notes, setNotes] = useState(post?.notes ?? "");
  const [story, setStory] = useState(post?.kind === "story");
  const [trial, setTrial] = useState(post?.targets.find((t) => t.options?.trial !== undefined)?.options.trial ?? true);
  const [date, setDate] = useState(post?.scheduled_at ? localDate(post.scheduled_at, tz).date : defaults?.date ?? "");
  const [time, setTime] = useState(post?.scheduled_at ? hhmm(post.scheduled_at, tz) : "");
  const [slots, setSlots] = useState<{ at: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const capRef = useRef<HTMLTextAreaElement>(null);

  const kind = useMemo(() => {
    if (story) return "story";
    if (!items.length) return "text";
    if (items.length > 1) return "carousel";
    return items[0].mime.startsWith("video/") ? "reel" : "photo";
  }, [items, story]);

  const brandAccounts = s.accounts.filter((a) => a.brand_id === brandId);
  const [accountIds, setAccountIds] = useState<string[]>(post?.targets.map((t) => t.account_id) ?? []);
  const userPicked = useRef(!!post);
  // Default: every account of the brand that supports this kind.
  useEffect(() => {
    if (!userPicked.current) setAccountIds(brandAccounts.filter((a) => SUPPORTS[a.platform].includes(kind)).map((a) => a.id));
  }, [brandId, kind, s.accounts]);

  useEffect(() => {
    if (!brandId) return;
    api(`/brands/${brandId}/slots?count=6`).then(setSlots).catch(() => {});
  }, [brandId]);

  useEffect(() => {
    capRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") save("approve");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  async function addFiles(files: FileList | File[]) {
    const list = [...files].filter((f) => /^(image\/(jpeg|png|webp)|video\/(mp4|quicktime))$/.test(f.type));
    if (!list.length) return toast("Use JPEG, PNG, MP4 or MOV files", "error");
    const temp: Item[] = list.map((f) => ({ id: `tmp-${Math.random()}`, url: "", localUrl: URL.createObjectURL(f), mime: f.type, uploading: 0 }));
    setItems((cur) => [...cur, ...temp]);
    await Promise.all(list.map(async (f, i) => {
      const tid = temp[i].id;
      try {
        const m = await upload(f, await readDims(f), (p) => setItems((cur) => cur.map((x) => (x.id === tid ? { ...x, uploading: p } : x))));
        setItems((cur) => cur.map((x) => (x.id === tid ? { ...x, ...m, uploading: undefined } : x)));
      } catch (e) {
        setItems((cur) => cur.map((x) => (x.id === tid ? { ...x, error: (e as Error).message } : x)));
        toast((e as Error).message, "error");
      }
    }));
  }

  async function addCover(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    const m = await upload(f, await readDims(f), () => {});
    setCover({ ...m, localUrl: URL.createObjectURL(f) });
  }

  const move = (i: number, d: number) => setItems((cur) => {
    const n = [...cur];
    const j = i + d;
    if (j < 0 || j >= n.length) return cur;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const scheduledAt = date && time ? zonedToUtc(date, time, tz) : null;
  const uploading = items.some((i) => i.uploading !== undefined);
  const picked = s.accounts.filter((a) => accountIds.includes(a.id));
  const over = picked.filter((a) => caption.length > LIMITS[a.platform]);
  const hasIg = picked.some((a) => a.platform === "instagram");

  async function save(mode: "draft" | "submit" | "approve") {
    if (busy || uploading) return;
    if (items.some((i) => i.error)) return toast("Remove the files that failed to upload", "error");
    if (mode === "approve" && !scheduledAt) return toast("Pick a date and time first", "error");
    if (scheduledAt && scheduledAt < Date.now() - 60_000 && mode === "approve") return toast("That time is in the past", "error");
    setBusy(true);
    const body = {
      brand_id: brandId, kind, caption, notes: notes || null,
      media_ids: items.map((i) => i.id), cover_media_id: kind === "reel" ? cover?.id ?? null : null,
      account_ids: accountIds, scheduled_at: scheduledAt, trial,
    };
    try {
      let p: Post = post ? await api(`/posts/${post.id}`, { method: "PATCH", body }) : await api("/posts", { body });
      if (mode !== "draft" && p.status === "draft") p = await api(`/posts/${p.id}/submit`, { method: "POST" });
      if (mode === "approve" && p.status !== "approved") p = await api(`/posts/${p.id}/approve`, { method: "POST" });
      upsertPost(p);
      toast(mode === "approve" ? `Scheduled for ${fmtFull(p.scheduled_at!, tz)}` : mode === "submit" ? "Sent for approval" : "Saved");
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    if (!post || !confirmDelete()) return;
    removePost(post.id);
    onClose();
    try { await api(`/posts/${post.id}`, { method: "DELETE" }); } catch (e) { upsertPost(post); toast((e as Error).message, "error"); }
  }

  const locked = post && ["publishing", "published", "partial"].includes(post.status);

  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files); }}>
        <header class="sheet-h">
          <select value={brandId} onChange={(e) => { setBrandId(e.currentTarget.value); userPicked.current = false; }} disabled={!!post}>
            {s.brands.map((b) => <option value={b.id}>{b.name}</option>)}
          </select>
          <span class="pill">{kind}</span>
          {post && <span class={`pill st-${post.status}`}>{post.status}</span>}
          <button class="icon ghost" onClick={onClose} title="Close (Esc)"><Icon.x /></button>
        </header>

        <div class="sheet-b">
          <div class="media-strip">
            {items.map((m, i) => (
              <div class="thumb" key={m.id}>
                {m.mime.startsWith("video/") ? <video src={m.localUrl || m.url} muted playsInline preload="metadata" /> : <img src={m.localUrl || m.url} />}
                {m.uploading !== undefined && <div class="prog"><div style={{ width: `${Math.round(m.uploading * 100)}%` }} /></div>}
                {m.error && <div class="err-badge">failed</div>}
                {!locked && (
                  <div class="thumb-ctl">
                    {items.length > 1 && <button onClick={() => move(i, -1)} disabled={i === 0}><Icon.left /></button>}
                    <button onClick={() => setItems((c) => c.filter((x) => x.id !== m.id))}><Icon.x /></button>
                    {items.length > 1 && <button onClick={() => move(i, 1)} disabled={i === items.length - 1}><Icon.right /></button>}
                  </div>
                )}
              </div>
            ))}
            {!locked && items.length < 20 && (
              <button class="thumb add" onClick={() => fileRef.current?.click()}>
                <Icon.plus /><span>{items.length ? "Add" : "Drop photos or a video"}</span>
              </button>
            )}
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime" hidden onChange={(e) => { addFiles(e.currentTarget.files!); e.currentTarget.value = ""; }} />
          </div>

          <textarea ref={capRef} class="caption" placeholder="Write a caption…" value={caption} onInput={(e) => setCaption(e.currentTarget.value)} disabled={locked} />
          <div class="counts">
            {[...new Set(picked.map((a) => a.platform))].map((p) => (
              <span class={caption.length > LIMITS[p] ? "over" : ""}><PlatformIcon p={p} /> {caption.length}/{LIMITS[p]}</span>
            ))}
          </div>

          <div class="row wrap">
            {brandAccounts.length === 0 && <span class="muted">No accounts on this brand yet. Connect them under Accounts.</span>}
            {brandAccounts.map((a) => {
              const ok = SUPPORTS[a.platform].includes(kind);
              const on = accountIds.includes(a.id) && ok;
              return (
                <button class={`chip ${on ? "on" : ""}`} disabled={!ok || locked} title={ok ? "" : `${a.platform} can't post a ${kind}`}
                  onClick={() => { userPicked.current = true; setAccountIds((c) => (c.includes(a.id) ? c.filter((x) => x !== a.id) : [...c, a.id])); }}>
                  <PlatformIcon p={a.platform} /> {a.username ? `@${a.username}` : a.name}
                </button>
              );
            })}
          </div>

          <div class="row wrap">
            {items.length === 1 && hasIg && <label class="check"><input type="checkbox" checked={story} onChange={(e) => setStory(e.currentTarget.checked)} disabled={locked} /> Post as an Instagram story</label>}
            {kind === "reel" && hasIg && <label class="check"><input type="checkbox" checked={trial} onChange={(e) => setTrial(e.currentTarget.checked)} disabled={locked} /> Trial Reel first (non-followers only)</label>}
            {kind === "reel" && (
              <label class="check">
                Cover: {cover ? <img class="mini" src={cover.localUrl || cover.url} /> : <span class="muted">auto</span>}
                <input type="file" accept="image/jpeg,image/png" onChange={(e) => addCover(e.currentTarget.files)} disabled={locked} />
              </label>
            )}
          </div>

          <div class="when">
            <div class="row">
              <input type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} disabled={locked} />
              <input type="time" value={time} step={300} onInput={(e) => setTime(e.currentTarget.value)} disabled={locked} />
              <span class="muted small">{tz.split("/")[1]?.replace("_", " ")}</span>
            </div>
            {!locked && slots.length > 0 && (
              <div class="row wrap">
                {slots.map((sl) => (
                  <button class={`chip small ${scheduledAt === sl.at ? "on" : ""}`} onClick={() => { setDate(localDate(sl.at, tz).date); setTime(hhmm(sl.at, tz)); }}>
                    {fmtFull(sl.at, tz)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <input class="notes" placeholder="Notes for the approver (optional)" value={notes} onInput={(e) => setNotes(e.currentTarget.value)} disabled={locked} />

          {post?.targets.some((t) => t.error || t.permalink) && (
            <div class="results">
              {post.targets.map((t) => (
                <div class="row small"><PlatformIcon p={t.platform} /> <b>{t.status}</b>
                  {t.permalink && <a href={t.permalink} target="_blank" rel="noreferrer">View post</a>}
                  {t.error && <span class="error-text">{t.error}</span>}
                </div>
              ))}
            </div>
          )}
          {over.length > 0 && <p class="error-text small">Caption is too long for {over.map((a) => a.platform).join(", ")}.</p>}
        </div>

        <footer class="sheet-f">
          {post && !locked && <button class="ghost danger" onClick={del}><Icon.trash /> Delete</button>}
          <span class="grow" />
          {!locked && <>
            <button class="ghost" onClick={() => save("draft")} disabled={busy || uploading}>Save draft</button>
            <button onClick={() => save("submit")} disabled={busy || uploading}>Send for approval</button>
            <button class="primary" onClick={() => save("approve")} disabled={busy || uploading || !scheduledAt} title="Ctrl/⌘ + Enter">
              <Icon.check /> Approve & schedule
            </button>
          </>}
        </footer>
      </div>
    </div>
  );
}

function confirmDelete() {
  // Avoid window.confirm: an inline double-click pattern would be nicer; for now keep it explicit.
  return window.confirm("Delete this post?");
}

export { get };

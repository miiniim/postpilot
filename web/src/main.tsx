import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import "./style.css";
import { api } from "./api";
import { bootstrap, navigate, optimistic, removePost, set, toast, upsertPost, useRoute, useStore, type Post } from "./store";
import { Composer } from "./Composer";
import { fmtDay, fmtFull, fmtTime, localDate, relative } from "./fmt";
import { Icon, PlatformIcon } from "./icons";
import { Accounts, Settings } from "./Settings";

type Open = { post?: Post; defaults?: { date?: string; brand_id?: string } } | null;

function App() {
  const s = useStore();
  const route = useRoute();
  const [open, setOpen] = useState<Open>(null);
  const [brandFilter, setBrandFilter] = useState<string>("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (open || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || e.metaKey || e.ctrlKey) return;
      if (e.key === "n" || e.key === "c") { e.preventDefault(); setOpen({ defaults: { brand_id: brandFilter || undefined } }); }
      if (e.key === "1") navigate("/");
      if (e.key === "2") navigate("/calendar");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, brandFilter]);

  if (!s.ready) return <div class="splash" />;
  if (!s.authed) return <Auth />;

  const path = route.split("?")[0];
  const pending = Object.values(s.posts).filter((p) => p.status === "pending").length;
  const failed = Object.values(s.posts).filter((p) => p.status === "failed" || p.status === "partial").length;

  return (
    <div class="app">
      <nav class="side">
        <div class="logo">PostPilot</div>
        <button class="primary block" onClick={() => setOpen({ defaults: { brand_id: brandFilter || undefined } })} title="New post (N)"><Icon.plus /> New post</button>
        <a href="/" class={path === "/" ? "on" : ""} onClick={link}><Icon.inbox /> Approve {pending > 0 && <span class="badge">{pending}</span>}</a>
        <a href="/calendar" class={path === "/calendar" ? "on" : ""} onClick={link}><Icon.cal /> Calendar {failed > 0 && <span class="badge red">{failed}</span>}</a>
        <a href="/accounts" class={path === "/accounts" ? "on" : ""} onClick={link}><Icon.link /> Brands & accounts</a>
        <a href="/settings" class={path === "/settings" ? "on" : ""} onClick={link}><Icon.gear /> Claude & settings</a>
        <div class="grow" />
        {s.brands.length > 1 && (
          <select class="brand-filter" value={brandFilter} onChange={(e) => setBrandFilter(e.currentTarget.value)}>
            <option value="">All brands</option>
            {s.brands.map((b) => <option value={b.id}>{b.name}</option>)}
          </select>
        )}
      </nav>
      <main>
        {path === "/" && <ApproveView brand={brandFilter} onOpen={setOpen} />}
        {path === "/calendar" && <CalendarView brand={brandFilter} onOpen={setOpen} />}
        {path === "/accounts" && <Accounts />}
        {path === "/settings" && <Settings />}
      </main>
      {open && <Composer key={open.post?.id ?? "new"} post={open.post} defaults={open.defaults} onClose={() => setOpen(null)} />}
      {s.toast && <div class={`toast ${s.toast.kind}`}>{s.toast.text}</div>}
    </div>
  );
}

function link(e: MouseEvent) {
  e.preventDefault();
  navigate((e.currentTarget as HTMLAnchorElement).getAttribute("href")!);
}

// ---------------- Approve ----------------

function ApproveView({ brand, onOpen }: { brand: string; onOpen: (o: Open) => void }) {
  const s = useStore();
  const brands = Object.fromEntries(s.brands.map((b) => [b.id, b]));
  const list = useMemo(() => Object.values(s.posts)
    .filter((p) => (p.status === "pending" || p.status === "draft") && (!brand || p.brand_id === brand))
    .sort((a, b) => (a.status === b.status ? (a.scheduled_at ?? 9e15) - (b.scheduled_at ?? 9e15) : a.status === "pending" ? -1 : 1)), [s.posts, brand]);
  const [sel, setSel] = useState(0);
  const ready = list.filter((p) => p.status === "pending" && p.scheduled_at && p.targets.length);

  const approve = (p: Post) => {
    if (!p.scheduled_at) return onOpen({ post: p });
    optimistic(p.id, { status: "approved" }, () => api(`/posts/${p.id}/approve`, { method: "POST" })).then(() => toast(`Approved for ${fmtFull(p.scheduled_at!, brands[p.brand_id]?.timezone)}`)).catch(() => {});
  };

  async function approveAll() {
    const ids = ready.map((p) => p.id);
    ids.forEach((id) => upsertPost({ ...s.posts[id], status: "approved" }));
    try {
      const r = await api("/posts/approve-bulk", { body: { ids } });
      toast(`Approved ${r.approved} posts`);
      await bootstrap();
    } catch (e) {
      toast((e as Error).message, "error");
      await bootstrap();
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (document.querySelector(".overlay") || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey) return;
      const p = list[Math.min(sel, list.length - 1)];
      if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); setSel((i) => Math.min(i + 1, list.length - 1)); }
      if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
      if (p && e.key === "a") approve(p);
      if (p && (e.key === "e" || e.key === "Enter")) onOpen({ post: p });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  useEffect(() => { document.querySelector(".card.sel")?.scrollIntoView({ block: "nearest" }); }, [sel]);

  return (
    <section>
      <header class="page-h">
        <h1>Approve</h1>
        <span class="muted small">J/K to move · A approve · E edit · N new</span>
        <span class="grow" />
        {ready.length > 1 && <button class="primary" onClick={approveAll}><Icon.check /> Approve all {ready.length}</button>}
      </header>
      {list.length === 0 && <Empty text="Nothing waiting. New posts from you or Claude show up here." />}
      <div class="cards">
        {list.map((p, i) => {
          const b = brands[p.brand_id];
          return (
            <article class={`card ${i === sel ? "sel" : ""}`} key={p.id} onClick={() => setSel(i)}>
              <Preview post={p} onClick={() => onOpen({ post: p })} />
              <div class="card-b">
                <div class="row small">
                  <span class="dot" style={{ background: b?.color }} /> <b>{b?.name}</b>
                  <span class="pill">{p.kind}{p.targets.some((t) => t.options?.trial) ? " · trial" : ""}</span>
                  {p.status === "draft" && <span class="pill st-draft">draft</span>}
                  {p.source === "mcp" && <span class="pill">by Claude</span>}
                </div>
                <p class="cap">{p.caption || <span class="muted">No caption</span>}</p>
                {p.notes && <p class="note small">{p.notes}</p>}
                <div class="row small muted">
                  {p.scheduled_at ? <span>{fmtFull(p.scheduled_at, b?.timezone)} · {relative(p.scheduled_at)}</span> : <span class="error-text">No time set</span>}
                  <span class="grow" />
                  {p.targets.map((t) => <span title={t.username ?? t.name}><PlatformIcon p={t.platform} /></span>)}
                </div>
                <div class="row">
                  <button class="primary" onClick={(e) => { e.stopPropagation(); approve(p); }}><Icon.check /> Approve</button>
                  <button onClick={(e) => { e.stopPropagation(); onOpen({ post: p }); }}>Edit</button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Preview({ post, onClick, small }: { post: Post; onClick?: () => void; small?: boolean }) {
  const m = post.cover ?? post.media[0];
  const isVid = !post.cover && post.media[0]?.mime.startsWith("video/");
  return (
    <div class={`preview ${small ? "small" : ""}`} onClick={onClick}>
      {!m ? <div class="text-prev">{post.caption.slice(0, 140)}</div>
        : isVid ? <video src={`${m.url}#t=0.5`} muted playsInline preload="metadata" />
        : <img src={m.url} loading="lazy" decoding="async" />}
      {post.media.length > 1 && <span class="corner"><Icon.layers /> {post.media.length}</span>}
      {post.kind === "reel" && <span class="corner"><Icon.play /></span>}
    </div>
  );
}

// ---------------- Calendar ----------------

function startOfWeek(date: string) {
  const d = new Date(date + "T12:00:00Z");
  const dow = (d.getUTCDay() + 6) % 7; // Monday first
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
const addDays = (date: string, n: number) => { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function CalendarView({ brand, onOpen }: { brand: string; onOpen: (o: Open) => void }) {
  const s = useStore();
  const tz = s.brands.find((b) => b.id === brand)?.timezone ?? s.brands[0]?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDate(Date.now(), tz).date;
  const [start, setStart] = useState(startOfWeek(today));
  const weeks = 4;
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
  const brands = Object.fromEntries(s.brands.map((b) => [b.id, b]));

  // Load the window if it's outside what bootstrap fetched.
  useEffect(() => {
    const from = Date.parse(start + "T00:00:00Z") - 86_400_000;
    const to = Date.parse(addDays(start, weeks * 7) + "T00:00:00Z") + 86_400_000;
    api<Post[]>(`/posts?from=${from}&to=${to}`).then((ps) => set((st) => ({ posts: { ...st.posts, ...Object.fromEntries(ps.map((p) => [p.id, p])) } }))).catch(() => {});
  }, [start]);

  const byDay = useMemo(() => {
    const m: Record<string, Post[]> = {};
    for (const p of Object.values(s.posts)) {
      if (!p.scheduled_at || (brand && p.brand_id !== brand)) continue;
      const d = localDate(p.scheduled_at, tz).date;
      (m[d] ??= []).push(p);
    }
    for (const k in m) m[k].sort((a, b) => a.scheduled_at! - b.scheduled_at!);
    return m;
  }, [s.posts, brand, tz]);

  return (
    <section>
      <header class="page-h">
        <h1>Calendar</h1>
        <button class="icon" onClick={() => setStart(addDays(start, -7))}><Icon.left /></button>
        <button onClick={() => setStart(startOfWeek(today))}>Today</button>
        <button class="icon" onClick={() => setStart(addDays(start, 7))}><Icon.right /></button>
        <span class="muted">{fmtDay(Date.parse(start + "T12:00:00Z"), "UTC")} – {fmtDay(Date.parse(addDays(start, weeks * 7 - 1) + "T12:00:00Z"), "UTC")}</span>
      </header>
      <div class="cal">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div class="cal-h">{d}</div>)}
        {days.map((d) => (
          <div class={`cal-d ${d === today ? "today" : ""} ${d < today ? "past" : ""}`} key={d} onDblClick={() => onOpen({ defaults: { date: d, brand_id: brand || undefined } })}>
            <div class="cal-n">{Number(d.slice(8))}</div>
            {(byDay[d] ?? []).map((p) => (
              <button class={`ev st-${p.status}`} key={p.id} onClick={() => onOpen({ post: p })} title={p.caption}>
                <Preview post={p} small />
                <span class="ev-t">
                  <span class="dot" style={{ background: brands[p.brand_id]?.color }} />
                  {fmtTime(p.scheduled_at!, tz)}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <p class="muted small">Double-click a day to add a post. Colors: grey draft, amber waiting for approval, green approved, blue published, red failed.</p>
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <div class="empty">{text}</div>;
}

// ---------------- Auth ----------------

function Auth() {
  const s = useStore();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  async function submit(e: Event) {
    e.preventDefault();
    setErr("");
    try {
      await api(`/auth/${mode}`, { body: { email, password: pw } });
      await bootstrap();
    } catch (x) { setErr((x as Error).message); }
  }
  return (
    <div class="auth">
      <form onSubmit={submit}>
        <div class="logo big">PostPilot</div>
        <input type="email" placeholder="Email" value={email} onInput={(e) => setEmail(e.currentTarget.value)} autoFocus required />
        <input type="password" placeholder="Password (8+ characters)" value={pw} onInput={(e) => setPw(e.currentTarget.value)} required minLength={8} />
        {err && <p class="error-text small">{err}</p>}
        <button class="primary block">{mode === "login" ? "Sign in" : "Create account"}</button>
        <button type="button" class="ghost block" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
          {mode === "login" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}

void removePost;
bootstrap();
render(<App />, document.getElementById("app")!);

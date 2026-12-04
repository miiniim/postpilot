import { useEffect, useState } from "preact/hooks";
import { api } from "./api";
import { bootstrap, set, toast, useStore, type Brand } from "./store";
import { Icon, PlatformIcon } from "./icons";

const TZS = ["America/Los_Angeles", "America/Denver", "America/Chicago", "America/New_York", "Europe/London", "Europe/Paris", "Australia/Sydney"];

export function Accounts() {
  const s = useStore();
  const q = new URLSearchParams(location.search);
  useEffect(() => {
    if (q.get("connected")) toast(`Connected ${q.get("connected")} account(s). Assign each one to a brand below.`);
    if (q.get("error")) toast(q.get("error")!, "error");
    if (q.get("connected") || q.get("error")) history.replaceState(null, "", "/accounts");
  }, []);

  async function addBrand() {
    const name = (document.getElementById("new-brand") as HTMLInputElement).value.trim();
    if (!name) return;
    try {
      await api("/brands", { body: { name, color: randomColor() } });
      (document.getElementById("new-brand") as HTMLInputElement).value = "";
      await bootstrap();
    } catch (e) { toast((e as Error).message, "error"); }
  }

  async function assign(accountId: string, brandId: string) {
    set((st) => ({ accounts: st.accounts.map((a) => (a.id === accountId ? { ...a, brand_id: brandId || null } : a)) }));
    try { await api(`/accounts/${accountId}`, { method: "PATCH", body: { brand_id: brandId || null } }); }
    catch (e) { toast((e as Error).message, "error"); bootstrap(); }
  }

  async function disconnect(accountId: string) {
    if (!window.confirm("Disconnect this account? Its tokens are deleted. Scheduled posts to it won't go out.")) return;
    await api(`/accounts/${accountId}`, { method: "DELETE" });
    bootstrap();
  }

  return (
    <section>
      <header class="page-h"><h1>Brands & accounts</h1></header>

      <h2>Brands</h2>
      <div class="list">
        {s.brands.map((b) => <BrandRow b={b} key={b.id} />)}
        <div class="row">
          <input id="new-brand" placeholder="New brand name" onKeyDown={(e) => e.key === "Enter" && addBrand()} />
          <button onClick={addBrand}><Icon.plus /> Add brand</button>
          <span class="muted small">{s.brands.length}/{s.me?.brand_limit ?? 5} brands</span>
        </div>
      </div>

      <h2>Connected accounts</h2>
      <div class="row wrap">
        <a class="btn primary" href="/oauth/meta/start"><Icon.ig /> <Icon.fb /> Connect Instagram + Facebook</a>
        <a class="btn" href="/oauth/threads/start"><Icon.th /> Connect Threads</a>
      </div>
      <div class="list">
        {s.accounts.length === 0 && <p class="muted">No accounts yet.</p>}
        {s.accounts.map((a) => (
          <div class="row acct" key={a.id}>
            {a.avatar_url ? <img class="avatar" src={a.avatar_url} /> : <span class="avatar"><PlatformIcon p={a.platform} /></span>}
            <PlatformIcon p={a.platform} />
            <b>{a.username ? `@${a.username}` : a.name}</b>
            {a.status !== "ok" && <span class="pill st-failed">reconnect needed</span>}
            <span class="grow" />
            <select value={a.brand_id ?? ""} onChange={(e) => assign(a.id, e.currentTarget.value)}>
              <option value="">No brand</option>
              {s.brands.map((b) => <option value={b.id}>{b.name}</option>)}
            </select>
            <button class="icon ghost" onClick={() => disconnect(a.id)} title="Disconnect"><Icon.trash /></button>
          </div>
        ))}
      </div>
    </section>
  );
}

function BrandRow({ b }: { b: Brand }) {
  const [wd, setWd] = useState((b.slots.weekday ?? []).join(", "));
  const [we, setWe] = useState((b.slots.weekend ?? []).join(", "));
  const parse = (v: string) => v.split(",").map((x) => x.trim()).filter((x) => /^\d{1,2}:\d{2}$/.test(x)).map((x) => x.padStart(5, "0"));
  async function save(patch: Partial<Brand>) {
    try { await api(`/brands/${b.id}`, { method: "PATCH", body: patch }); bootstrap(); }
    catch (e) { toast((e as Error).message, "error"); }
  }
  return (
    <div class="row wrap brand-row">
      <input type="color" value={b.color} onChange={(e) => save({ color: e.currentTarget.value })} />
      <input class="brand-name" value={b.name} onChange={(e) => save({ name: e.currentTarget.value })} />
      <select value={b.timezone} onChange={(e) => save({ timezone: e.currentTarget.value })}>
        {[...new Set([b.timezone, ...TZS])].map((t) => <option value={t}>{t}</option>)}
      </select>
      <label class="small">Weekdays <input class="slots" value={wd} onInput={(e) => setWd(e.currentTarget.value)} onChange={() => save({ slots: { weekday: parse(wd), weekend: parse(we) } })} /></label>
      <label class="small">Weekends <input class="slots" value={we} onInput={(e) => setWe(e.currentTarget.value)} onChange={() => save({ slots: { weekday: parse(wd), weekend: parse(we) } })} /></label>
    </div>
  );
}

export function Settings() {
  const s = useStore();
  const [tokens, setTokens] = useState<any[]>([]);
  const [fresh, setFresh] = useState<{ token: string; mcp_url: string } | null>(null);
  const load = () => api("/tokens").then(setTokens);
  useEffect(() => { load(); }, []);

  async function create() {
    const t = await api("/tokens", { body: { name: "Claude" } });
    setFresh(t);
    load();
  }
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast("Copied"));

  return (
    <section>
      <header class="page-h"><h1>Claude & settings</h1></header>
      <h2>Connect Claude (MCP)</h2>
      <p class="muted">Claude can upload media, draft posts and schedule a month at a time. Everything lands in Approve; nothing publishes until you approve it.</p>
      <button class="primary" onClick={create}><Icon.plus /> Create Claude connection</button>
      {fresh && (
        <div class="secret">
          <p class="small"><b>Copy this now.</b> It won't be shown again.</p>
          <label class="small muted">Connector URL (claude.ai → Settings → Connectors → Add custom connector)</label>
          <div class="row"><code>{fresh.mcp_url}</code><button onClick={() => copy(fresh.mcp_url)}>Copy</button></div>
          <label class="small muted">Claude Code</label>
          <div class="row"><code>claude mcp add --transport http postpilot {fresh.mcp_url}</code><button onClick={() => copy(`claude mcp add --transport http postpilot ${fresh.mcp_url}`)}>Copy</button></div>
        </div>
      )}
      <div class="list">
        {tokens.map((t) => (
          <div class="row" key={t.id}>
            <code>{t.prefix}…</code> {t.name}
            <span class="muted small">{t.last_used_at ? `used ${new Date(t.last_used_at).toLocaleString()}` : "never used"}</span>
            <span class="grow" />
            <button class="ghost danger" onClick={async () => { await api(`/tokens/${t.id}`, { method: "DELETE" }); load(); }}>Revoke</button>
          </div>
        ))}
      </div>

      <h2>Account</h2>
      <p class="muted small">{s.me?.email} · {s.me?.plan} plan</p>
      <button onClick={async () => { await api("/auth/logout", { method: "POST" }); location.href = "/"; }}>Sign out</button>
    </section>
  );
}

function randomColor() {
  return ["#ff5a1f", "#7c3aed", "#0ea5e9", "#10b981", "#f59e0b", "#ec4899"][Math.floor(Math.random() * 6)];
}

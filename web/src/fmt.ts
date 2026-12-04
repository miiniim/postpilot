import { localDate, zonedToUtc } from "../../src/worker/time";
export { localDate, zonedToUtc };

const cache = new Map<string, Intl.DateTimeFormat>();
function f(tz: string, opts: Intl.DateTimeFormatOptions) {
  const k = tz + JSON.stringify(opts);
  let x = cache.get(k);
  if (!x) cache.set(k, (x = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts })));
  return x;
}
export const fmtTime = (t: number, tz: string) => f(tz, { hour: "numeric", minute: "2-digit" }).format(t).replace(":00", "").replace(" ", "").toLowerCase();
export const fmtDay = (t: number, tz: string) => f(tz, { weekday: "short", month: "short", day: "numeric" }).format(t);
export const fmtFull = (t: number, tz: string) => `${fmtDay(t, tz)}, ${fmtTime(t, tz)}`;
export const hhmm = (t: number, tz: string) => f(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
export const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function relative(t: number) {
  const d = t - Date.now();
  const abs = Math.abs(d);
  const m = Math.round(abs / 60000);
  const s = m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

export class PlatformError extends Error {
  constructor(message: string, public retryable: boolean, public code?: number, public needsReauth = false) {
    super(message);
  }
}

/** Call a Graph-style API. Params go in the form body for POST so tokens stay out of URLs/logs. */
export async function graph<T = any>(method: "GET" | "POST", url: string, params: Record<string, string | number | boolean | undefined>, headers: Record<string, string> = {}): Promise<T> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined) clean[k] = String(v);
  const body = new URLSearchParams(clean);
  const res = method === "GET"
    ? await fetch(`${url}${url.includes("?") ? "&" : "?"}${body}`, { headers })
    : await fetch(url, { method, body, headers });
  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok || data?.error) {
    const e = data?.error ?? {};
    const code = Number(e.code ?? res.status);
    const msg = e.error_user_msg || e.message || `HTTP ${res.status}`;
    // 190 = invalid/expired token; 10/200-299 = permission problems. Those need the user to reconnect.
    const needsReauth = code === 190 || (code >= 200 && code < 300) || code === 10;
    // 1, 2, 4, 17, 32, 341, 9007 (media not ready), 5xx are worth retrying.
    const retryable = !needsReauth && (res.status >= 500 || [1, 2, 4, 17, 32, 341, 9007, 2207051].includes(code) || e.is_transient === true);
    throw new PlatformError(msg, retryable, code, needsReauth);
  }
  return data as T;
}

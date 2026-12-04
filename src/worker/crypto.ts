import { b64url, fromB64 } from "./util";

let cachedKey: { raw: string; key: CryptoKey } | null = null;

async function aesKey(raw: string): Promise<CryptoKey> {
  if (cachedKey?.raw === raw) return cachedKey.key;
  if (!raw) throw new Error("ENC_KEY secret is not set");
  const key = await crypto.subtle.importKey("raw", fromB64(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
  cachedKey = { raw, key };
  return key;
}

/** Encrypt a platform token for storage. Format: v1.<iv>.<ciphertext> */
export async function seal(encKey: string, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(encKey), new TextEncoder().encode(plaintext));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

export async function open(encKey: string, sealed: string): Promise<string> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("bad sealed value");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await aesKey(encKey), fromB64(ct));
  return new TextDecoder().decode(pt);
}

const ITER = 100_000; // Workers caps PBKDF2 at 100k

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(pw, salt, ITER);
  return `pbkdf2$${ITER}$${b64url(salt)}$${b64url(bits)}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, iter, salt, hash] = stored.split("$");
  if (alg !== "pbkdf2") return false;
  const bits = new Uint8Array(await pbkdf2(pw, fromB64(salt), Number(iter)));
  const want = fromB64(hash);
  if (bits.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ want[i];
  return diff === 0;
}

async function pbkdf2(pw: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, 256);
}

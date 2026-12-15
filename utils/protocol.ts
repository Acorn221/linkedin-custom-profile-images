// Shared constants and helpers for every context that touches the upload flow:
// the MAIN-world hook, the isolated bridge, the service worker and the panel.
//
// Keep this file dependency-free so Vite can bundle it into all of them.

export type Step = "validate" | "put" | "save";

export const LIMITS = {
  /** Hard cap for the file the panel hands to the page hook. */
  fileBytes: 10 * 1024 * 1024,
  /** Warn above this size; LinkedIn may reject very large uploads. */
  warnFileBytes: 5 * 1024 * 1024,
  /** Longest log line forwarded to the dev sink. */
  logLine: 2000,
  /** Records kept while the dev sink is down. */
  queue: 500,
  /** An armed swap is dropped after this long. */
  armTtlMs: 15 * 60_000,
  /** A failed PUT can be re-swapped once inside this window. */
  retryWindowMs: 60_000,
  /** How long the bridge waits for the page hook to acknowledge an arm. */
  ackTimeoutMs: 1500,
  /** Page → background message budget, per window. */
  bridgeBudget: 400,
  bridgeWindowMs: 10_000,
} as const;

// ---- wire tags ------------------------------------------------------------
// Kept as literal keys so the page hook and bridge can talk without importing
// extension APIs. The names match the existing recon protocol.

export const TAGS = {
  log: "__liReconLog",
  cap: "__liReconCap",
  armed: "__liReconArmed",
  swapped: "__liReconSwapped",
  swapFailed: "__liReconSwapFailed",
  result: "__liReconResult",
  arm: "__liReconArm",
  disarm: "__liReconDisarm",
  replay: "__liReconReplay",
  ping: "__liReconPing",
} as const;

// ---- misc helpers ---------------------------------------------------------

export function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function truncate(s: string, n: number = LIMITS.logLine): string {
  return s.length > n ? `${s.slice(0, n)}… (${s.length - n} chars truncated)` : s;
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function isRetryableStatus(status: number | null): boolean {
  return status === null || status === 408 || status === 429 || status >= 500;
}

export function retryDetail(status: number | null): string {
  if (status == null) return "network error";
  if (status === 413) return "too large (413)";
  if (status === 400) return "rejected at ingest (400) — wrong format or declared MIME";
  return `HTTP ${status}`;
}

// A MIME shape check that also rejects header-injection attempts from UI
// messages or page postMessage spoofing.
export function sanitizeContentType(ct: unknown): string {
  const s = typeof ct === "string" ? ct.trim().toLowerCase() : "";
  if (!s) return "";
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(s) ? s : "";
}

export function sanitizeFilename(name: unknown): string {
  return typeof name === "string" ? name.replace(/[\r\n\t]/g, " ").trim().slice(0, 120) : "";
}

// Show origin + path only. Upload URLs contain signed capabilities and query
// strings can carry tokens; logs should not become a credential store.
export function safeUrl(url: string): string {
  try {
    const u = new URL(url, "https://www.linkedin.com/");
    const q = u.search ? "?…" : "";
    return truncate(`${u.origin}${u.pathname}${q}`, 400);
  } catch {
    return truncate(url, 400);
  }
}

// ---- base64 ---------------------------------------------------------------
// Extension messages are JSON-serialised, so ArrayBuffers cannot cross a
// runtime boundary directly. Base64 is the cheapest portable encoding.

export function b64ByteLength(b64: string): number {
  const clean = b64.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
  if (!clean) return 0;
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
}

export function decodeB64(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
  const bin = atob(clean); // throws on malformed input
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeB64(bytes: Uint8Array): string {
  // Chunked so String.fromCharCode spread never hits the argument limit.
  const CHUNK = 0x4000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// ---- redaction ------------------------------------------------------------

const SENSITIVE_KEY =
  /(^|[-_.])(authorization|cookie|csrf|token|secret|password|passwd|session|signature|sig|api[-_]?key|access[-_]?key)([-_.]|$)/i;

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = SENSITIVE_KEY.test(k) ? `[redacted ${String(v).length} chars]` : truncate(String(v), 300);
  }
  return out;
}

export function redactJson(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[…]";
  if (typeof value === "string") return truncate(value, 300);
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactJson(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? `[redacted ${String(v).length} chars]` : redactJson(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

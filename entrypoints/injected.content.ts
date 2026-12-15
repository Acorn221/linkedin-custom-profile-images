// Runs in the MAIN world (document_start, all frames) so it sees LinkedIn's
// real window.fetch/XHR before the app boots.
//
// Job: capture the 3-step photo/banner flow and, when the panel arms a swap,
// replace the body of the *display* upload PUT with the user's bytes — after
// Google/LinkedIn client-side validation, before the network I/O happens.
//
// Everything in here is page-world code: no extension APIs, no imports from
// WXT. Communication is window.postMessage only.
import {
  LIMITS,
  TAGS,
  asRecord,
  decodeB64,
  formatBytes,
  isRetryableStatus,
  newId,
  redactHeaders,
  redactJson,
  retryDetail,
  safeUrl,
  sanitizeContentType,
  sanitizeFilename,
  truncate,
} from "@/utils/protocol";

type Kind = "validate" | "put" | "save";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
  at: string;
}

interface SwapState {
  armed: boolean;
  buf: ArrayBuffer | null;
  ct: string;
  armId: string;
  filename: string;
  expiresAt: number;
}

interface PendingRetry {
  buf: ArrayBuffer;
  ct: string;
  armId: string;
  url: string;
  until: number;
  retried: boolean;
}

const VALIDATE_PATHS = ["validateanduploadprofilephoto", "profileimageregister"];
const SAVE_PATHS = ["saveprofilepicture", "saveprofilebackgroundimage"];
// Only the shown image, never the "-original-" sibling upload.
const PUT_PATHS = ["/profile-uploadedimage/", "/profile-uploadedbackgroundimage/"];

export default defineContentScript({
  matches: ["*://*.linkedin.com/*"],
  runAt: "document_start",
  allFrames: true,
  world: "MAIN",
  globalName: false,
  main() {
    install();
  },
});

function install() {
  const w = window as any;
  if (w.__liReconInstalled) return; // content script re-injection / duplicate load
  w.__liReconInstalled = true;

  const TAG = "%c[animated-avatar]";
  const CSS = "color:#8b5cf6;font-weight:bold";
  const ORIGIN = location.origin && location.origin !== "null" ? location.origin : "*";
  const frameTag = window === window.top ? "top" : `frame:${truncate(location.pathname || "?", 40)}`;

  const post = (msg: unknown) => {
    try {
      window.postMessage(msg, ORIGIN);
    } catch {
      /* page torn down */
    }
  };

  const fmt = (a: any): string => {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || a.message;
    if (a instanceof Blob) return `Blob(${formatBytes(a.size)}, ${a.type || "no type"})`;
    if (a instanceof ArrayBuffer) return `ArrayBuffer(${formatBytes(a.byteLength)})`;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  };

  // Verbose capture logging is for development only; store builds stay quiet.
  const log = import.meta.env.DEV
    ? (...args: any[]) => {
        try {
          console.log(TAG, CSS, frameTag, ...args);
        } catch {
          /* ignore */
        }
        const line = args.map(fmt).join(" ");
        post({ [TAGS.log]: true, line: truncate(line), level: "info" });
      }
    : () => {};

  const warn = (...args: any[]) => {
    try {
      console.warn(TAG, frameTag, ...args);
    } catch {
      /* ignore */
    }
    if (import.meta.env.DEV) {
      const line = args.map(fmt).join(" ");
      post({ [TAGS.log]: true, line: truncate(line), level: "warn" });
    }
  };

  const now = () => new Date().toISOString().slice(11, 23);

  // ---- headers ------------------------------------------------------------
  const hdrObj = (h: any): Record<string, string> => {
    const o: Record<string, string> = {};
    if (!h) return o;
    try {
      new Headers(h as HeadersInit).forEach((v, k) => {
        o[k] = v;
      });
      return o;
    } catch {
      try {
        for (const k of Object.keys(h)) o[k] = String(h[k]);
      } catch {
        /* ignore */
      }
      return o;
    }
  };

  const hdrGet = (h: any, name: string): string => {
    if (!h) return "";
    if (h instanceof Headers) return h.get(name) || "";
    try {
      const headers = new Headers(h as HeadersInit);
      return headers.get(name) || "";
    } catch {
      const lowered = name.toLowerCase();
      for (const k of Object.keys(h)) if (k.toLowerCase() === lowered) return String(h[k]);
      return "";
    }
  };

  const forceCT = (headers: any, ct: string): any => {
    if (!ct) return headers;
    try {
      const h = new Headers(headers as HeadersInit | undefined);
      h.set("content-type", ct);
      return h;
    } catch {
      return headers;
    }
  };

  const sanitizeCT = (ct: unknown): string => sanitizeContentType(ct);

  // ---- captured state -----------------------------------------------------
  const captured: { validate?: Captured; put?: Captured; save?: Captured } = {};

  const describeBody = (body: any): string => {
    if (body == null) return "(no body)";
    if (body instanceof Blob) return `Blob ${formatBytes(body.size)} ${body.type || "(no type)"}`;
    if (body instanceof ArrayBuffer) return `ArrayBuffer ${formatBytes(body.byteLength)}`;
    if (ArrayBuffer.isView(body)) return `${body.constructor.name} ${formatBytes(body.byteLength)}`;
    if (typeof body === "string") return truncate(body, 600);
    if (typeof FormData !== "undefined" && body instanceof FormData) return "FormData";
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return truncate(body.toString(), 600);
    if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return "ReadableStream";
    return typeof body;
  };

  const logBody = (kind: Kind, body: any) => {
    if (body == null) {
      log(`${kind} body: (none)`);
      return;
    }
    if (typeof body === "string") {
      try {
        log(`${kind} body:`, redactJson(JSON.parse(body)));
      } catch {
        log(`${kind} body(raw):`, truncate(body, 600));
      }
      return;
    }
    log(`${kind} body:`, describeBody(body));
  };

  const notifyCapture = (kind: Kind) => {
    post({ [TAGS.cap]: true, capKind: kind });
  };

  const notifyArmed = (armed: boolean, armId: string, reason: string, error?: string) => {
    post({ [TAGS.armed]: true, armed, armId, reason, error: error || undefined });
  };

  const postResult = (step: Kind, status: number | null, ok: boolean, detail?: string) => {
    post({ [TAGS.result]: true, step, status, ok, detail: detail || undefined });
  };

  const classify = (rawUrl: string, rawMethod: string): Kind | null => {
    const method = String(rawMethod || "GET").toUpperCase();
    let url = rawUrl;
    try {
      url = new URL(rawUrl, location.href).href;
    } catch {
      /* keep raw */
    }
    const u = url.toLowerCase();
    if (VALIDATE_PATHS.some((p) => u.includes(p))) return "validate";
    if (SAVE_PATHS.some((p) => u.includes(p))) return "save";
    if (method === "PUT" && PUT_PATHS.some((p) => u.includes(p))) return "put";
    return null;
  };

  const capture = (
    kind: Kind,
    url: string,
    method: string,
    headers: any,
    body: any,
    transport: "fetch" | "xhr",
  ) => {
    const rawHeaders = hdrObj(headers);
    const rec: Captured = { url, method, headers: rawHeaders, body, at: now() };
    captured[kind] = rec;
    log(`captured ${kind.toUpperCase()} (${transport}) @ ${rec.at}`, {
      url: safeUrl(url),
      method,
      headers: redactHeaders(rawHeaders),
    });
    if (kind !== "put") logBody(kind, body);
    else log(`${kind} body:`, describeBody(body));
    notifyCapture(kind);
  };

  // ---- swap state ---------------------------------------------------------
  const swap: SwapState = { armed: false, buf: null, ct: "", armId: "", filename: "", expiresAt: 0 };
  let pendingRetry: PendingRetry | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;

  const clearExpiry = () => {
    if (expiryTimer != null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  };

  const onExpire = () => {
    if (!swap.armed) return;
    swap.armed = false;
    swap.buf = null;
    const id = swap.armId;
    log("swap expired before the upload fired — click Arm again");
    notifyArmed(false, id, "expired");
  };

  const armSwap = (fileB64: unknown, ct: unknown, filename: unknown, armId: unknown) => {
    const id = typeof armId === "string" && armId ? armId : newId();
    if (typeof fileB64 !== "string" || !fileB64) {
      log("arm rejected: no file bytes in message");
      notifyArmed(false, id, "error", "no file bytes");
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = decodeB64(fileB64);
    } catch {
      log("arm rejected: invalid base64 payload");
      notifyArmed(false, id, "error", "invalid base64 payload");
      return;
    }
    if (!bytes.byteLength) {
      log("arm rejected: empty file");
      notifyArmed(false, id, "error", "empty file");
      return;
    }
    if (bytes.byteLength > LIMITS.fileBytes) {
      log(`arm rejected: ${formatBytes(bytes.byteLength)} exceeds ${formatBytes(LIMITS.fileBytes)} cap`);
      notifyArmed(false, id, "error", `file exceeds ${formatBytes(LIMITS.fileBytes)} cap`);
      return;
    }

    swap.buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    swap.ct = sanitizeCT(ct);
    swap.armId = id;
    swap.filename = sanitizeFilename(filename);
    swap.armed = true;
    swap.expiresAt = Date.now() + LIMITS.armTtlMs;
    pendingRetry = null;
    clearExpiry();
    expiryTimer = setTimeout(onExpire, LIMITS.armTtlMs);

    log(
      `SWAP ARMED (${formatBytes(bytes.byteLength)}${swap.ct ? `, ${swap.ct}` : ""}${
        swap.filename ? `, ${swap.filename}` : ""
      }) — now change your photo or banner`,
    );
    notifyArmed(true, swap.armId, "armed");
  };

  const disarmSwap = (reason: string, keepRetry = false) => {
    const wasArmed = swap.armed;
    swap.armed = false;
    swap.buf = null;
    clearExpiry();
    if (!keepRetry) pendingRetry = null;
    if (wasArmed) log(`swap disarmed (${reason})`);
    notifyArmed(false, swap.armId, reason);
  };

  const maybeSwap = (kind: Kind, body: any, url: string): { body: any; ct: string; swapped: boolean; armId: string } => {
    if (kind !== "put" || !swap.armed || !swap.buf) return { body, ct: "", swapped: false, armId: "" };
    if (Date.now() > swap.expiresAt) {
      onExpire();
      return { body, ct: "", swapped: false, armId: "" };
    }

    const buf = swap.buf;
    const ct = swap.ct || "application/octet-stream";
    const armId = swap.armId;
    const blob = new Blob([buf], { type: ct });
    const n = buf.byteLength;

    // One-shot, but remember the buffer briefly so a pure network/5xx retry of
    // the *same* display PUT can be re-swapped automatically. Preserve the
    // retried flag so a failed retry cannot arm yet another retry.
    const alreadyRetried = pendingRetry?.retried === true;
    pendingRetry = {
      buf,
      ct,
      armId,
      url,
      until: Date.now() + LIMITS.retryWindowMs,
      retried: alreadyRetried,
    };
    swap.armed = false;
    swap.buf = null;
    clearExpiry();

    log(`↔ SWAPPED display PUT body → ${formatBytes(n)} as ${ct} (your file is now the upload)`);
    post({
      [TAGS.swapped]: true,
      armId,
      bytes: n,
      ct,
      url: safeUrl(url),
    });
    return { body: blob, ct, swapped: true, armId };
  };

  const handlePutResult = (status: number | null, ok: boolean, swapped: boolean, armId = "") => {
    // Only the request that actually carried swapped bytes may drive the swap
    // state machine. A sibling PUT to the same path (or a stale in-flight
    // request) must not clear/re-arm another request's retry buffer.
    if (!swapped) return;
    // The arm was replaced while this request was in flight: report nothing so
    // a late response cannot clobber the new generation.
    if (armId && swap.armId !== armId && pendingRetry?.armId !== armId) return;
    postResult("put", status, ok);
    if (ok) {
      pendingRetry = null;
      log("PUT accepted — waiting for LinkedIn's save step");
      return;
    }

    if (pendingRetry && isRetryableStatus(status) && !pendingRetry.retried && Date.now() <= pendingRetry.until) {
      const p = pendingRetry;
      pendingRetry = { ...p, retried: true, until: Date.now() + LIMITS.retryWindowMs };
      swap.buf = p.buf;
      swap.ct = p.ct;
      swap.armId = p.armId;
      swap.armed = true;
      swap.expiresAt = Date.now() + LIMITS.retryWindowMs;
      clearExpiry();
      expiryTimer = setTimeout(onExpire, LIMITS.retryWindowMs);
      log(`PUT failed (${status ?? "network"}) — auto re-armed once for the retry`);
      notifyArmed(true, p.armId, "retry");
      return;
    }

    pendingRetry = null;
    const detail = retryDetail(status);
    log(`PUT failed (${status ?? "network"}) — swap cleared: ${detail}`);
    const id = armId || swap.armId;
    post({ [TAGS.swapFailed]: true, armId: id, status, detail });
    notifyArmed(false, id, "failed", detail);
  };

  // ---- fetch hook ---------------------------------------------------------
  const origFetch = window.fetch.bind(window);
  const hookedFetch = function (this: any, input: any, init: any = {}) {
    let kind: Kind | null = null;
    let swapped = false;
    let swapArmId = "";
    try {
      const req = typeof Request !== "undefined" && input instanceof Request ? input : null;
      const url =
        typeof input === "string"
          ? input
          : typeof URL !== "undefined" && input instanceof URL
            ? input.href
            : req
              ? req.url
              : String(input?.url ?? "");
      const method = String(init?.method || req?.method || "GET");
      kind = classify(url, method);
      if (!kind) return origFetch(input, init);

      const body = init?.body;
      capture(kind, url, method, init?.headers ?? req?.headers, body, "fetch");

      let nextInit = init;
      if (kind === "put") {
        const s = maybeSwap(kind, body, url);
        if (s.swapped) {
          swapped = true;
          swapArmId = s.armId;
          nextInit = { ...init, body: s.body };
          // A copied `duplex: "half"` is only valid for streaming bodies.
          delete (nextInit as any).duplex;
          nextInit.headers = forceCT(init?.headers ?? req?.headers, s.ct);
        }
      }

      const p = origFetch(input, nextInit);
      p.then(
        (r: Response) => {
          log(`  ${kind!.toUpperCase()} (fetch) → ${r.status} ${r.statusText}`);
          if (kind === "put") handlePutResult(r.status, r.ok, swapped, swapArmId);
          else postResult(kind!, r.status, r.ok);
        },
        (e: any) => {
          log(`  ${kind!.toUpperCase()} (fetch) → network error: ${e?.message || String(e)}`);
          if (kind === "put") handlePutResult(null, false, swapped, swapArmId);
          else postResult(kind!, null, false);
        },
      );
      return p;
    } catch (e: any) {
      warn("fetch observe error:", e?.stack || e?.message || String(e));
      // Never fall back to the original bytes after the swap was consumed: the
      // panel would report a swap while LinkedIn uploaded the unmodified body.
      if (swapped) throw e;
      return origFetch(input, init);
    }
  };
  window.fetch = hookedFetch as typeof window.fetch;
  log("fetch hook installed");

  // ---- XHR hook (LinkedIn's uploader uses XHR for progress events) --------
  const xhrMeta = new WeakMap<
    XMLHttpRequest,
    { method: string; url: string; headers: Record<string, string>; ct?: string }
  >();
  const swappedXhr = new WeakMap<XMLHttpRequest, string>();
  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  const XSH = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string, ...rest: any[]) {
    xhrMeta.set(this, { method: String(method), url: String(url), headers: {} });
    return XO.apply(this, [method, url, ...rest] as any);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest, k: string, v: string) {
    const value = String(v);
    const meta = xhrMeta.get(this);
    const lower = k.toLowerCase();

    // XHR appends repeated setRequestHeader calls with ", " instead of
    // replacing, so a content-type declared before the arm would survive next
    // to our swap type. Buffer it for classified PUTs and apply the final
    // value exactly once in send().
    if (meta && lower === "content-type" && classify(meta.url, meta.method) === "put") {
      meta.ct = meta.ct == null ? value : `${meta.ct}, ${value}`;
      meta.headers["content-type"] = meta.ct;
      return;
    }

    if (meta) meta.headers[k] = value;
    return XSH.apply(this, [k, value] as any);
  };

  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: any) {
    let sendBody = body;
    try {
      const meta = xhrMeta.get(this);
      const kind = meta ? classify(meta.url, meta.method) : null;
      if (meta && kind) {
        const s = kind === "put" ? maybeSwap(kind, body, meta.url) : { body, ct: "", swapped: false, armId: "" };
        if (s.swapped) {
          swappedXhr.set(this, s.armId);
          sendBody = s.body;
        }
        if (kind === "put" && (s.swapped || meta.ct != null)) {
          const finalCT = s.swapped ? s.ct : meta.ct || "";
          meta.headers["content-type"] = finalCT;
          // Bypass our hook: the native header has not been set yet, so this
          // is a single application rather than an append.
          try {
            XSH.call(this, "content-type", finalCT);
          } catch {
            /* some browsers reject re-setting it */
          }
        }
        capture(kind, meta.url, meta.method, meta.headers, body, "xhr");
        this.addEventListener(
          "load",
          () => {
            try {
              const status = this.status || null;
              const ok = status != null && status >= 200 && status < 300;
              log(`  ${kind.toUpperCase()} (xhr) → ${this.status} ${this.statusText}`);
              if (kind === "put") handlePutResult(status, ok, swappedXhr.has(this), swappedXhr.get(this) || "");
              else postResult(kind, status, ok);
            } catch {
              /* ignore */
            }
          },
          { once: true },
        );
        const failed = (why: string) => {
          log(`  ${kind.toUpperCase()} (xhr) → ${why}`);
          if (kind === "put") handlePutResult(null, false, swappedXhr.has(this), swappedXhr.get(this) || "");
          else postResult(kind, null, false);
        };
        this.addEventListener("error", () => failed("network error"), { once: true });
        this.addEventListener("timeout", () => failed("timed out"), { once: true });
        this.addEventListener(
          "abort",
          () => {
            log(`  ${kind.toUpperCase()} (xhr) → aborted`);
            if (kind === "put" && swappedXhr.has(this)) {
              const id = swappedXhr.get(this) || swap.armId;
              // A stale abort from a superseded generation must not clear a
              // freshly armed swap.
              if (id !== swap.armId && pendingRetry?.armId !== id) return;
              // A user cancel must not auto re-arm the next upload.
              pendingRetry = null;
              const detail = "upload aborted — swap cleared";
              post({ [TAGS.swapFailed]: true, armId: id, status: null, detail });
              notifyArmed(false, id, "failed", detail);
            }
          },
          { once: true },
        );
      }
    } catch (e: any) {
      warn("xhr observe error:", e?.stack || e?.message || String(e));
    }
    return XS.apply(this, [sendBody] as any);
  };

  log(`XHR hook installed (${frameTag})`);

  // ---- replay API (dev only) ---------------------------------------------
  // Kept for console debugging. Gate it to dev builds: a page script must not
  // be able to call replaySave() with the captured CSRF token in a store build.
  const replayHeaders = (headers: Record<string, string>, ct?: string): Record<string, string> => {
    const h = { ...headers };
    for (const k of Object.keys(h)) {
      if (/^(content-length|host|connection|origin|referer)$/i.test(k)) delete h[k];
    }
    if (ct) h["content-type"] = ct;
    return h;
  };

  async function replayPut(buf: ArrayBuffer, forceCT?: string) {
    if (!captured.put) throw new Error("no PUT captured yet — change your photo/banner once first");
    const ct = sanitizeCT(forceCT) || hdrGet(captured.put.headers, "content-type") || "application/octet-stream";
    const headers = replayHeaders(captured.put.headers, ct);
    if (!hdrGet(headers, "mediatypefamily")) headers["mediatypefamily"] = "STILLIMAGE";
    log(`PUT replay (${formatBytes(buf.byteLength)}, ${ct}) → ${safeUrl(captured.put.url)}`);
    const r = await origFetch(captured.put.url, {
      method: "PUT",
      mode: "cors",
      credentials: "include",
      headers,
      body: buf,
    });
    log(`  PUT replay → ${r.status} ${r.statusText}`);
    return r.status;
  }

  function tuneBody(body: string, tune: Record<string, number | null | undefined>) {
    let b = body;
    for (const [k, v] of Object.entries(tune)) {
      if (v == null) continue;
      b = b.replace(new RegExp(`("${k}":)\\s*-?\\d+(?:\\.\\d+)?`, "g"), `$1${v}`);
    }
    return b;
  }

  async function saveBody(raw: any): Promise<string> {
    if (typeof raw === "string") return raw;
    if (raw instanceof Blob) return raw.text();
    if (raw == null) return "{}";
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }

  async function replaySave(tune: Record<string, number | null> = {}) {
    if (!captured.save) throw new Error("no SAVE captured yet — change your photo/banner once first");
    const csrf = hdrGet(captured.save.headers, "csrf-token");
    const body = tuneBody(await saveBody(captured.save.body), tune);
    const headers = replayHeaders(
      { ...captured.save.headers, ...(csrf ? { "csrf-token": csrf } : {}) },
      "application/json",
    );
    if (!hdrGet(headers, "x-li-rsc-stream")) headers["x-li-rsc-stream"] = "true";
    log(`SAVE (csrf ${csrf ? `${csrf.slice(0, 8)}…` : "missing"}) → ${safeUrl(captured.save.url)}`);
    const r = await origFetch(captured.save.url, {
      method: "POST",
      mode: "cors",
      credentials: "include",
      headers,
      body,
    });
    const txt = await r.text().catch(() => "");
    log(`  SAVE → ${r.status} ${r.statusText} | ${txt.slice(0, 200) || "(empty)"}`);
    return r.status;
  }

  async function replayFull(buf: ArrayBuffer, opts: { forceCT?: string; saturation?: number | null } = {}) {
    const putStatus = await replayPut(buf, opts.forceCT);
    if (putStatus < 200 || putStatus >= 300) {
      log(`FULL REPLAY aborted — PUT returned ${putStatus}`);
      return putStatus;
    }
    const saveStatus = await replaySave({ saturation: opts.saturation ?? null });
    log("FULL REPLAY done. Hard-reload, re-download the avatar, fingerprint it.");
    return saveStatus;
  }

  if (import.meta.env.DEV) {
    w.__liRecon = {
      installed: true,
      frame: frameTag,
      captured,
      get swap() {
        return {
          armed: swap.armed,
          armId: swap.armId,
          ct: swap.ct,
          filename: swap.filename,
          expiresAt: swap.expiresAt,
          pendingRetry: pendingRetry ? { armId: pendingRetry.armId, retried: pendingRetry.retried } : null,
        };
      },
      arm: (b64: string, ct?: string, name?: string) => armSwap(b64, ct, name, newId()),
      disarm: (reason = "console") => disarmSwap(reason),
      replayPut,
      replaySave,
      replayFull,
    };
  }

  // ---- messages from the isolated bridge --------------------------------
  window.addEventListener("message", (e) => {
    if (e.source !== window) return;
    if (e.origin && e.origin !== location.origin && e.origin !== "null") return;
    const d = asRecord(e.data);
    if (!d) return;

    if (d[TAGS.arm] === true) {
      armSwap(d.fileB64, d.ct, d.filename, d.armId);
    } else if (d[TAGS.disarm] === true) {
      disarmSwap(String(d.reason || "user"), d.keepRetry === true);
    } else if (import.meta.env.DEV && d[TAGS.replay] === true) {
      try {
        const bytes = typeof d.fileB64 === "string" ? decodeB64(d.fileB64) : new Uint8Array(0);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const ct = typeof d.ct === "string" ? d.ct : undefined;
        const sat = typeof d.saturation === "number" ? d.saturation : null;
        if (d.mode === "put") void replayPut(buf, ct);
        else if (d.mode === "save") void replaySave({ saturation: sat });
        else void replayFull(buf, { forceCT: ct, saturation: sat });
      } catch (err: any) {
        warn("replay error:", err?.stack || err?.message || String(err));
      }
    }
  });

  if (window === window.top) {
    log("hooks ready. Controls live in the extension side panel (photo or banner).");
  }
}

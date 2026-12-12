// Runs in the MAIN world → can hook LinkedIn's real fetch/XHR.
// Captures the 3-step upload flow and, when armed, swaps the display PUT body
// for your own bytes. Talks to the content script via window.postMessage.
export default defineUnlistedScript(() => {
  type Kind = "validate" | "put" | "save";
  type Captured = { url: string; headers: Record<string, string>; body: any; at: string };

  // ---- logging -------------------------------------------------------------
  const post = (msg: Record<string, unknown>) => { try { window.postMessage(msg, "*"); } catch {} };
  const fmt = (a: unknown) => {
    if (typeof a === "string") return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  // Verbose capture logging is for development only; store builds stay quiet.
  const log = import.meta.env.DEV
    ? (...a: unknown[]) => {
        console.log("%c[animated-avatar]", "color:#8b5cf6;font-weight:bold", ...a);
        post({ __liReconLog: true, kind: "log", line: a.map(fmt).join(" ") }); // → SW → WS → recon.log
      }
    : () => {};
  const warn = (...a: unknown[]) => { console.warn("[animated-avatar]", ...a); log(...a); };
  const errText = (e: any) => e?.stack || e?.message || String(e);
  const now = () => new Date().toISOString().slice(11, 23);

  // ---- capture -------------------------------------------------------------
  const captured: Partial<Record<Kind, Captured>> = {};

  const classify = (url: string, method: string): Kind | null => {
    // Profile photo and banner share the same 3-step shape, so both map onto
    // the same slots:  register/validate → PUT display bytes → save
    if (url.includes("validateAndUploadProfilePhoto")) return "validate"; // pfp
    if (url.includes("profileImageRegister")) return "validate";          // banner
    if (url.includes("saveProfilePicture")) return "save";                // pfp
    if (url.includes("saveProfileBackgroundImage")) return "save";        // banner
    // Two PUTs fire per upload: the shown image (…-uploadedImage / …-uploadedBackgroundImage)
    // and the untouched original (…-original-uploadedImage…). Swap only the DISPLAY one —
    // the "/profile-…/" leading slash excludes the "-original-" variants.
    if (method.toUpperCase() === "PUT" &&
        (url.includes("/profile-uploadedImage/") ||
         url.includes("/profile-uploadedBackgroundImage/"))) return "put";
    return null;
  };

  const record = (kind: Kind, via: "fetch" | "xhr", method: string, url: string, headers: Record<string, string>, body: any) => {
    const rec: Captured = { url, headers, body, at: now() };
    captured[kind] = rec;
    log(`captured ${kind.toUpperCase()} (${via}) @ ${rec.at}`, { url, method, headers });
    if (kind !== "put") {
      try { log(`${kind} body:`, JSON.parse(body)); } catch { log(`${kind} body(raw):`, body); }
    }
    post({ __liReconCap: true, capKind: kind });
  };

  // response status → log + side panel progress (upload / save succeeded or failed)
  const onResult = (kind: Kind, via: "fetch" | "xhr", status: number, statusText: string) => {
    log(`  ${kind.toUpperCase()} (${via}) → ${status} ${statusText}`);
    if (kind !== "validate") post({ __liReconResult: true, capKind: kind, status });
  };

  const headersToObj = (h: HeadersInit | undefined): Record<string, string> => {
    const o: Record<string, string> = {};
    if (h) new Headers(h).forEach((v, k) => (o[k] = v));
    return o;
  };

  // ---- live body-swap ------------------------------------------------------
  // When armed, the next DISPLAY PUT's body is replaced with our bytes, so
  // LinkedIn uploads OUR image and its own Save processes it.
  const b64ToBuf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
  const swap: { armed: boolean; buf: ArrayBuffer | null; ct: string } = { armed: false, buf: null, ct: "" };
  const notifyArmed = (armed: boolean) => post({ __liReconArmed: true, armed });

  window.addEventListener("message", (e) => {
    const d: any = e.data;
    if (e.source !== window || !d) return;
    if (d.__liReconArm === true) {
      swap.buf = d.fileB64 ? b64ToBuf(d.fileB64) : null;
      swap.ct = d.ct || "";
      swap.armed = !!swap.buf;
      log(`SWAP ARMED (${(swap.buf?.byteLength ?? 0).toLocaleString()}B${swap.ct ? ", " + swap.ct : ""}) — now do a normal photo change`);
      notifyArmed(swap.armed);
    } else if (d.__liReconDisarm === true) {
      swap.armed = false;
      swap.buf = null;
      log("swap disarmed");
      notifyArmed(false);
    }
  });

  // Returns the body to actually upload (swapped if this is the armed display PUT).
  // Wrapped in a typed Blob so fetch/XHR send our MIME as Content-Type — otherwise
  // LinkedIn's image/png (from its canvas blob) mismatches our bytes → 400.
  const maybeSwap = (kind: Kind, body: any): any => {
    if (kind !== "put" || !swap.armed || !swap.buf) return body;
    swap.armed = false; // one-shot
    notifyArmed(false);
    const ct = swap.ct || "application/octet-stream";
    log(`↔ SWAPPED display PUT body → ${swap.buf.byteLength.toLocaleString()}B as ${ct} (LinkedIn now uploads your file)`);
    // let the background clear sibling frames/tabs that were armed but never fired
    post({ __liReconSwapped: true });
    return new Blob([swap.buf], { type: ct });
  };

  // ---- fetch hook ----------------------------------------------------------
  // Nothing here may prevent the real request: any hook error falls through.
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input: RequestInfo | URL, init: RequestInit = {}) {
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = String(init.method || (input as Request).method || "GET");
      const kind = classify(url, method);
      if (kind) {
        record(kind, "fetch", method, url, headersToObj(init.headers), init.body);
        if (kind === "put") init = { ...init, body: maybeSwap(kind, init.body) };
        const p = origFetch(input, init);
        p.then((r) => onResult(kind, "fetch", r.status, r.statusText), () => onResult(kind, "fetch", 0, "network error"));
        return p;
      }
    } catch (e) { warn("fetch observe error:", errText(e)); }
    return origFetch(input, init);
  };

  // ---- XHR hook (uploaders often use XHR for progress events) ---------------
  type Meta = { method: string; url: string; headers: Record<string, string> };
  const metaOf = new WeakMap<XMLHttpRequest, Meta>();
  const { open: XO, send: XS, setRequestHeader: XSH } = XMLHttpRequest.prototype;

  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
    metaOf.set(this, { method, url: String(url), headers: {} });
    return (XO as Function).apply(this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest, k: string, v: string) {
    const meta = metaOf.get(this);
    // if we're about to swap this display PUT, force our MIME on its content-type
    if (meta && k.toLowerCase() === "content-type" && swap.armed && swap.ct &&
        classify(meta.url, meta.method) === "put") v = swap.ct;
    if (meta) meta.headers[k.toLowerCase()] = v;
    return XSH.call(this, k, v);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: any) {
    let sendBody = body;
    try {
      const meta = metaOf.get(this);
      const kind = meta && classify(meta.url, meta.method);
      if (meta && kind) {
        record(kind, "xhr", meta.method, meta.url, meta.headers, body);
        this.addEventListener("loadend", () => onResult(kind, "xhr", this.status, this.statusText));
        sendBody = maybeSwap(kind, body);
      }
    } catch (e) { warn("xhr observe error:", errText(e)); }
    return XS.call(this, sendBody);
  };

  // ---- console replay API (window.__liRecon) --------------------------------
  // Manual re-send of the captured PUT/SAVE with your own bytes, for poking at
  // the pipeline from DevTools. Runs here so requests stay same-origin.
  async function replayPut(buf: ArrayBuffer, ct = "application/octet-stream") {
    if (!captured.put) throw new Error("no PUT captured yet");
    log(`PUT replay (${buf.byteLength.toLocaleString()}B, ${ct}) → ${captured.put.url.slice(0, 80)}…`);
    const r = await origFetch(captured.put.url, {
      method: "PUT", mode: "cors", credentials: "include",
      headers: { "content-type": ct, mediatypefamily: "STILLIMAGE" },
      body: buf,
    });
    log(`  PUT replay → ${r.status} ${r.statusText}`);
    return r.status;
  }

  // overwrite numeric JSON fields (e.g. {saturation: 0}) in the captured SAVE body
  const tuneBody = (body: string, tune: Record<string, number | null | undefined>) =>
    Object.entries(tune).reduce(
      (b, [k, v]) => v == null ? b : b.replace(new RegExp(`("${k}":)\\s*-?\\d+(?:\\.\\d+)?`, "g"), `$1${v}`),
      body,
    );

  async function replaySave(tune: Record<string, number | null> = {}) {
    if (!captured.save) throw new Error("no SAVE captured yet");
    const csrf = captured.save.headers["csrf-token"] ?? "";
    log(`SAVE (csrf ${csrf.slice(0, 16)}…) → ${captured.save.url.slice(0, 80)}…`);
    const r = await origFetch(captured.save.url, {
      method: "POST", mode: "cors", credentials: "include",
      headers: { "content-type": "application/json", "csrf-token": csrf, "x-li-rsc-stream": "true" },
      body: tuneBody(String(captured.save.body), tune),
    });
    const txt = await r.text().catch(() => "");
    log(`  SAVE → ${r.status} ${r.statusText} | ${txt.slice(0, 200) || "(empty)"}`);
    return r.status;
  }

  async function replayFull(buf: ArrayBuffer, opts: { ct?: string; saturation?: number | null } = {}) {
    await replayPut(buf, opts.ct);
    await replaySave({ saturation: opts.saturation ?? null });
    log("FULL REPLAY done. Hard-reload, re-download the avatar, fingerprint it.");
  }

  (window as any).__liRecon = { captured, replayPut, replaySave, replayFull };

  log(`fetch/XHR hooks installed. frame=${location.origin}${location.pathname}`);
});

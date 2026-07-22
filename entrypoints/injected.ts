// Runs in the MAIN world → can hook LinkedIn's real window.fetch.
// Captures the 3-step profile-photo flow and lets you replay it with your own bytes.
export default defineUnlistedScript(() => {
  const TAG = "%c[li-recon]";
  const CSS = "color:#0a66c2;font-weight:bold";
  const fmt = (a: any) => {
    if (typeof a === "string") return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  const log = (...a: any[]) => {
    console.log(TAG, CSS, ...a);
    // ship a flat text line to the content-script bridge (→ SW → WS → file)
    const line = a.map(fmt).join(" ");
    try { window.postMessage({ __liReconLog: true, kind: "log", line }, "*"); } catch {}
  };

  type Captured = { url: string; headers: Record<string, string>; body: any; at: string };
  const captured: { validate?: Captured; put?: Captured; save?: Captured } = {};
  (window as any).__liRecon = { captured };

  // tell the side panel (via content-script bridge) which steps are captured
  const notifyCapture = (capKind: string) => {
    try { window.postMessage({ __liReconCap: true, capKind }, "*"); } catch {}
  };

  // ---- helpers -------------------------------------------------------------
  const hdrGet = (h: any, k: string): string => {
    if (!h) return "";
    if (h instanceof Headers) return h.get(k) || "";
    for (const key of Object.keys(h)) if (key.toLowerCase() === k.toLowerCase()) return h[key];
    return "";
  };
  const hdrObj = (h: any): Record<string, string> => {
    const o: Record<string, string> = {};
    if (!h) return o;
    if (h instanceof Headers) { h.forEach((v, k) => (o[k] = v)); return o; }
    for (const k of Object.keys(h)) o[k] = h[k];
    return o;
  };
  const now = () => new Date().toISOString().slice(11, 23);

  const classify = (url: string, method: string): keyof typeof captured | null => {
    // Profile photo AND banner (background image) share the same 3-step shape, so
    // both map onto the same validate/put/save slots and reuse the one swap path.
    //   register/validate → PUT display bytes → save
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

  // ---- live body-swap ------------------------------------------------------
  // When armed, the very next DISPLAY PUT's body is replaced with our bytes, so
  // LinkedIn uploads OUR image and its own Save processes it. No replay/timing.
  const b64ToBuf = (b64: string): ArrayBuffer => {
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  };
  const swap: { armed: boolean; buf: ArrayBuffer | null; ct: string } = { armed: false, buf: null, ct: "" };
  const notifyArmed = (armed: boolean) => { try { window.postMessage({ __liReconArmed: true, armed }, "*"); } catch {} };
  window.addEventListener("message", (e) => {
    const d: any = e.data;
    if (e.source !== window || !d) return;
    if (d.__liReconArm === true) {
      swap.buf = d.fileB64 ? b64ToBuf(d.fileB64) : null;
      swap.ct = d.ct || "";
      swap.armed = !!swap.buf;
      log(`SWAP ARMED (${swap.buf ? swap.buf.byteLength.toLocaleString() : 0}B${swap.ct ? ", " + swap.ct : ""}) — now do a normal photo change`);
      notifyArmed(swap.armed);
    } else if (d.__liReconDisarm === true) {
      swap.armed = false; swap.buf = null; log("swap disarmed"); notifyArmed(false);
    }
  });
  // returns the body to actually upload (swapped if this is the armed display PUT).
  // We wrap in a typed Blob so XHR/fetch sets Content-Type to our file's MIME —
  // otherwise LinkedIn's image/png (from its canvas blob) mismatches our bytes → 400.
  const maybeSwap = (kind: string | null, body: any): any => {
    if (kind === "put" && swap.armed && swap.buf) {
      const n = swap.buf.byteLength;
      swap.armed = false; // one-shot: swap this upload only
      notifyArmed(false);
      const ct = swap.ct || "application/octet-stream";
      log(`↔ SWAPPED display PUT body → ${n.toLocaleString()}B as ${ct} (LinkedIn now uploads your file)`);
      // Tell the background the swap was consumed so it can clear any sibling
      // frames/tabs that were broadcast-armed but never fired (stale-buffer guard).
      try { window.postMessage({ __liReconSwapped: true }, "*"); } catch {}
      return new Blob([swap.buf], { type: ct });
    }
    return body;
  };

  // ---- fetch hook ----------------------------------------------------------
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input: any, init: any = {}) {
    // Observe passively; the returned promise is ALWAYS the untouched origFetch.
    try {
      const url = typeof input === "string" ? input : input?.url ?? "";
      const method = (init?.method || (input?.method) || "GET").toString();
      const kind = classify(url, method);
      if (kind) {
        const rec: Captured = { url, headers: hdrObj(init?.headers), body: init?.body, at: now() };
        captured[kind] = rec;
        log(`captured ${kind.toUpperCase()} (fetch) @ ${rec.at}`, { url, method, headers: rec.headers });
        if (kind === "save" || kind === "validate") {
          try { log(`${kind} body:`, JSON.parse(rec.body)); } catch { log(`${kind} body(raw):`, rec.body); }
        }
        notifyCapture(kind);
        if (kind === "put") init = { ...init, body: maybeSwap(kind, init?.body) }; // swap if armed
        const p = origFetch(input, init);
        p.then((r) => { try { log(`  ${kind.toUpperCase()} (fetch) → ${r.status} ${r.statusText}`); } catch {} }).catch(() => {});
        return p;
      }
    } catch (e: any) { try { log("fetch observe error:", e?.stack || e?.message || String(e)); } catch {} }
    return origFetch(input, init);
  };
  log("fetch hook installed. Change your profile photo OR banner to capture validate/PUT/save.");

  // ---- XHR hook (uploaders often use XHR for progress events) ---------------
  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  const XSH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (this: any, method: string, url: string, ...rest: any[]) {
    this.__li = { method, url, headers: {} as Record<string, string> };
    return XO.apply(this, [method, url, ...rest] as any);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (this: any, k: string, v: string) {
    let val = v;
    // if we're about to swap this display PUT, force our MIME on any content-type header
    if (this.__li && k.toLowerCase() === "content-type" && swap.armed && swap.ct
        && classify(this.__li.url, this.__li.method) === "put") {
      val = swap.ct;
    }
    if (this.__li) this.__li.headers[k] = val;
    return XSH.apply(this, [k, val] as any);
  };
  XMLHttpRequest.prototype.send = function (this: any, body?: any) {
    // Observation + optional body swap; nothing here may prevent the real send.
    let sendBody = body;
    try {
      const meta = this.__li;
      const kind = meta ? classify(meta.url, meta.method) : null;
      if (meta && kind) {
        captured[kind] = { url: meta.url, headers: meta.headers, body, at: now() };
        log(`captured ${kind.toUpperCase()} (xhr) @ ${captured[kind]!.at}`, { url: meta.url, method: meta.method, headers: meta.headers });
        if (kind === "save" || kind === "validate") {
          try { log(`${kind} body:`, JSON.parse(body)); } catch { log(`${kind} body(raw len):`, body?.byteLength ?? String(body).length); }
        }
        this.addEventListener("load", () => { try { log(`  ${kind.toUpperCase()} (xhr) → ${this.status} ${this.statusText}`); } catch {} });
        notifyCapture(kind);
        sendBody = maybeSwap(kind, body); // ← swap OUR image in if armed
      }
    } catch (e: any) { try { log("xhr observe error:", e?.stack || e?.message || String(e)); } catch {} }
    return XS.apply(this, [sendBody] as any); // ALWAYS send (possibly-swapped body)
  };
  log(`XHR hook installed. frame=${location.origin}${location.pathname}`);

  // ---- replay API ----------------------------------------------------------
  async function replayPut(buf: ArrayBuffer, forceCT?: string) {
    if (!captured.put) throw new Error("no PUT captured yet");
    const ct = forceCT || "application/octet-stream";
    log(`PUT replay (${buf.byteLength.toLocaleString()}B, ${ct}) → ${captured.put.url.slice(0, 80)}…`);
    const r = await origFetch(captured.put.url, {
      method: "PUT", mode: "cors", credentials: "include",
      headers: { "content-type": ct, mediatypefamily: "STILLIMAGE" },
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

  async function replaySave(tune: Record<string, number | null> = {}) {
    if (!captured.save) throw new Error("no SAVE captured yet");
    const csrf = hdrGet(captured.save.headers, "csrf-token");
    const body = tuneBody(String(captured.save.body), tune);
    log(`SAVE (csrf ${csrf.slice(0, 16)}…) → ${captured.save.url.slice(0, 80)}…`);
    const r = await origFetch(captured.save.url, {
      method: "POST", mode: "cors", credentials: "include",
      headers: { "content-type": "application/json", "csrf-token": csrf, "x-li-rsc-stream": "true" },
      body,
    });
    const txt = await r.text().catch(() => "");
    log(`  SAVE → ${r.status} ${r.statusText} | ${txt.slice(0, 200) || "(empty)"}`);
    return r.status;
  }

  async function replayFull(buf: ArrayBuffer, opts: { forceCT?: string; saturation?: number | null } = {}) {
    await replayPut(buf, opts.forceCT);
    await replaySave({ saturation: opts.saturation ?? null });
    log("FULL REPLAY done. Hard-reload, re-download the avatar, fingerprint it.");
  }

  Object.assign((window as any).__liRecon, { replayPut, replaySave, replayFull });

  // ---- replay driven from the side panel (content-script relays here) ------
  // main world runs the replay so requests stay same-origin (cookies + Origin).
  window.addEventListener("message", async (e) => {
    const d: any = e.data;
    if (e.source !== window || !d || d.__liReconReplay !== true) return;
    try {
      const buf = d.fileB64 ? b64ToBuf(d.fileB64) : new ArrayBuffer(0);
      const ct = d.ct || undefined;
      const sat = d.saturation ?? null;
      if (d.mode === "put") await replayPut(buf, ct);
      else if (d.mode === "save") await replaySave({ saturation: sat });
      else await replayFull(buf, { forceCT: ct, saturation: sat });
    } catch (err: any) { log("replay error:", err?.stack || err?.message || String(err)); }
  });

  if (window === window.top) log("hooks ready. Controls live in the extension side panel.");
});

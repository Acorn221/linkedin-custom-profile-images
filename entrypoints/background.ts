// Background service worker:
//  - opens the setup guide on install
//  - holds the pending file (chosen in the side panel) and hands it to every
//    LinkedIn frame, including tabs that load later; clears it once used or
//    when the side panel closes
//  - waits for the page hook to acknowledge an arm, so a dead/orphaned hook is
//    detectable and recoverable
//  - mirrors upload progress to storage.session for the panel and guide
//  - (dev builds only) streams logs to the local recon.log sink
import { LI_MATCH, PANEL_PORT, type Pending, type SwapProgress } from "@/utils/shared";
import {
  LIMITS,
  TAGS,
  asRecord,
  b64ByteLength,
  formatBytes,
  newId,
  sanitizeContentType,
  sanitizeFilename,
  truncate,
} from "@/utils/protocol";
import { onRuntimeMessage } from "@/utils/messaging";

const WS_URL = "ws://127.0.0.1:8973";
// storage.session has a 10 MB quota and JSON/base64 adds overhead. Files above
// this cannot be mirrored across a service-worker restart; the live arm still
// works, but a restart drops it instead of silently writing a corrupt copy.
const ARM_FILE_PERSIST_MAX = 8_000_000;

type Ack = { ok: boolean; error?: string; armId?: string };

export default defineBackground(() => {
  // open the side panel when the toolbar icon is clicked
  browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  // ---- dev log sink ----------------------------------------------------------
  // Only in `wxt dev` builds (store builds have no loopback permission). Chrome
  // logs every refused connection and that can't be suppressed, so failed
  // attempts back off instead of retrying per line.
  let ws: WebSocket | null = null;
  let wsOpen = false;
  let connecting = false;
  let nextAttemptAt = 0;
  let backoff = 1_000;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  const queue: string[] = [];

  const stopKeepalive = () => {
    if (keepaliveTimer != null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  };

  const startKeepalive = () => {
    stopKeepalive();
    // WS traffic extends the SW lifetime (Chrome 116+). The server ignores
    // this record; it exists so the socket does not look idle.
    keepaliveTimer = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ t: Date.now(), kind: "keepalive", line: "keepalive" }));
        } catch {
          /* let onclose handle it */
        }
      }
    }, 25_000);
  };

  const flush = () => {
    if (!ws || !wsOpen) return;
    try {
      while (queue.length) {
        const next = queue[0];
        if (next == null) break;
        ws.send(next);
        queue.shift();
      }
    } catch {
      /* socket died mid-flush; the queue keeps the rest */
    }
  };

  const scheduleReconnect = () => {
    if (!import.meta.env.DEV || reconnectTimer != null) return;
    const delay = Math.min(backoff, 30_000);
    backoff = Math.min(backoff * 2, 30_000);
    nextAttemptAt = Date.now() + delay;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  function connect() {
    if (!import.meta.env.DEV) return;
    if (ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING || connecting) return;
    if (Date.now() < nextAttemptAt) return;
    connecting = true;
    let sock: WebSocket;
    try {
      sock = new WebSocket(WS_URL);
    } catch {
      connecting = false;
      scheduleReconnect();
      return;
    }
    ws = sock;
    sock.onopen = () => {
      connecting = false;
      wsOpen = true;
      backoff = 1_000;
      nextAttemptAt = 0;
      startKeepalive();
      flush();
    };
    sock.onclose = () => {
      connecting = false;
      wsOpen = false;
      if (ws === sock) ws = null;
      stopKeepalive();
      scheduleReconnect();
    };
    sock.onerror = () => {
      // onclose runs next; keep the state machine in one place.
    };
  }

  const ship = (kind: string, line: string) => {
    if (!import.meta.env.DEV) return;
    queue.push(JSON.stringify({ t: Date.now(), kind, line: truncate(String(line), LIMITS.logLine) }));
    if (queue.length > LIMITS.queue) queue.splice(0, queue.length - LIMITS.queue); // sink down: drop oldest
    if (wsOpen) flush();
    else connect();
  };

  if (import.meta.env.DEV) connect();

  // ---- session state -----------------------------------------------------------
  // Kept in storage.session (not memory) because the service worker can be
  // stopped at any time; session storage survives that but not a browser restart.
  const session = browser.storage.session;
  const getPending = async () => ((await session.get("liPending")).liPending as Pending | undefined) ?? null;
  const getSwap = async () => ((await session.get("liSwap")).liSwap as SwapProgress | undefined) ?? null;
  const setSwap = (liSwap: SwapProgress | null) => session.set({ liSwap }).catch(() => {});
  const setPendingRaw = (liPending: Pending | null) => session.set({ liPending }).catch(() => {});

  // ---- tabs --------------------------------------------------------------------
  const linkedinTabs = async (): Promise<Browser.tabs.Tab[]> => {
    try {
      return await browser.tabs.query({ url: LI_MATCH });
    } catch {
      return [];
    }
  };

  const ackOf = (r: any): Ack => {
    if (r == null) return { ok: true }; // legacy bridge that doesn't respond
    if (typeof r === "object" && typeof r.ok === "boolean") {
      return { ok: r.ok, error: typeof r.error === "string" ? r.error : undefined, armId: r.armId };
    }
    return { ok: true };
  };

  /** Re-inject both worlds into a tab whose content scripts are orphaned. */
  const recoverTab = async (tabId: number): Promise<boolean> => {
    const target = { tabId, allFrames: true };
    let injected = false;
    try {
      await browser.scripting.executeScript({
        target,
        files: ["/content-scripts/content.js"],
      });
      injected = true;
    } catch (e: any) {
      ship("meta", `recover ${tabId}: isolated injection failed (${e?.message || e})`);
    }
    try {
      // Chrome 111+: execute in the page's own world.
      await (browser.scripting.executeScript as any)({
        target,
        files: ["/content-scripts/injected.js"],
        world: "MAIN",
        injectImmediately: true,
      });
      injected = true;
    } catch (e: any) {
      ship("meta", `recover ${tabId}: main-world injection failed (${e?.message || e})`);
    }
    if (injected) ship("meta", `re-injected content scripts into stale tab ${tabId}`);
    return injected;
  };

  const sendToTab = async (tabId: number, payload: Record<string, unknown>): Promise<Ack> => {
    const send = async () => ackOf(await browser.tabs.sendMessage(tabId, payload));
    const topOnly = async () => ackOf(await browser.tabs.sendMessage(tabId, payload, { frameId: 0 }));

    let first: Ack;
    try {
      first = await send();
    } catch {
      // Orphaned content script (extension reloaded while the tab stayed open).
      await recoverTab(tabId);
      try {
        first = await send();
      } catch (e: any) {
        return { ok: false, error: String(e?.message || "tab unreachable") };
      }
    }
    if (first.ok) return first;
    // With all-frames delivery, a dead frame can answer before a live one. Try
    // the top frame explicitly before declaring the tab unreachable.
    try {
      const top = await topOnly();
      if (top.ok) return top;
    } catch {
      /* no top-frame listener */
    }
    return first;
  };

  const armPayload = (p: Pending | null): Record<string, unknown> =>
    p
      ? { [TAGS.arm]: true, fileB64: p.b64, ct: p.ct, filename: p.name, armId: p.armId }
      : { [TAGS.disarm]: true, reason: "cleared" };

  const broadcast = async (p: Pending | null): Promise<{ delivered: number; total: number; error?: string }> => {
    const tabs = (await linkedinTabs()).filter((t) => t.id != null);
    const results = await Promise.all(
      tabs.map((t) => sendToTab(t.id as number, armPayload(p))),
    );
    return {
      delivered: results.filter((r) => r.ok).length,
      total: tabs.length,
      error: results.find((r) => r.error)?.error,
    };
  };

  const broadcastDisarm = async (reason: string, keepRetry = false) => {
    const tabs = await linkedinTabs();
    await Promise.all(
      tabs.map((t) =>
        t.id == null
          ? Promise.resolve()
          : browser.tabs.sendMessage(t.id, { [TAGS.disarm]: true, reason, keepRetry }).catch(() => undefined),
      ),
    );
  };

  const clearPending = async (reason: string) => {
    await setPendingRaw(null);
    await broadcastDisarm(reason);
    ship("meta", `pending cleared (${reason})`);
  };

  const setPending = async (p: Pending | null): Promise<Ack & { delivered?: number; total?: number }> => {
    if (!p) {
      await clearPending("panel cleared");
      return { ok: true };
    }

    const bytes = b64ByteLength(p.b64);
    if (!bytes) return { ok: false, error: "file is empty or not valid base64" };
    if (bytes > LIMITS.fileBytes) {
      return { ok: false, error: `file is ${formatBytes(bytes)} — max is ${formatBytes(LIMITS.fileBytes)}` };
    }

    const ct = sanitizeContentType(p.ct) || "application/octet-stream";
    const name = sanitizeFilename(p.name);
    const armId = p.armId || newId();
    const full: Pending = { b64: p.b64, ct, name, armId, bytes, at: Date.now() };

    // Keep the panel/guide in sync. A file too large for the session quota is
    // stored without its bytes so the UI still knows it is armed; if the SW
    // restarts, the next `hello` cannot re-arm it and the user re-picks.
    const persisted: Pending = full.b64.length <= ARM_FILE_PERSIST_MAX ? full : { ...full, b64: "" };
    await setPendingRaw(persisted);
    await setSwap(null);

    const r = await broadcast(full);
    if (r.total > 0 && r.delivered === 0) {
      // Keep the pending file: a tab may still load and ask for it via hello.
      return {
        ok: false,
        error: `${r.error || "page hook did not acknowledge"} — reload the LinkedIn tab and retry`,
        delivered: 0,
        total: r.total,
        armId,
      };
    }

    ship(
      "meta",
      `armed ${formatBytes(bytes)} as ${ct} in ${r.delivered}/${r.total} tab(s)${persisted.b64 ? "" : " (file too large to survive a SW restart)"}`,
    );
    return { ok: true, armId, delivered: r.delivered, total: r.total };
  };

  // ---- page/bridge messages ----------------------------------------------------
  const onPageArmed = async (msg: Record<string, unknown>) => {
    const armId = typeof msg.armId === "string" ? msg.armId : "";
    const isArmed = msg.armed === true;
    // Frames that were never armed report `armed:false` with an empty id when
    // they receive a broadcast disarm. Ignoring those prevents a stale ack
    // from clearing a brand-new arm.
    if (!armId && !isArmed) return;
    const p = await getPending();
    // Ignore reports from frames holding a previous arm generation.
    if (armId && p?.armId && armId !== p.armId) return;

    if (isArmed) {
      if (p && !p.armId) await setPendingRaw({ ...p, armId });
      ship("meta", `page hook acknowledged arm${armId ? ` ${armId.slice(0, 8)}` : ""}`);
      return;
    }

    const reason = typeof msg.reason === "string" ? msg.reason : "page";
    if (reason === "swapped") return; // onPageSwapped owns the transition
    if (reason === "retry") {
      ship("warn", "page hook re-armed once after a transient PUT failure");
      return;
    }

    // Terminal for this arm: clear the pending file so the panel does not
    // keep promising an upload that can never happen.
    await setPendingRaw(null);
    if (reason === "error") {
      ship("error", `arm rejected: ${typeof msg.error === "string" ? msg.error : "page hook error"}`);
    } else if (reason === "expired") {
      ship("warn", "arm expired before an upload fired");
    } else if (reason === "failed") {
      // onPageSwapFailed owns the status/detail; this is only the final clear.
    } else {
      ship("meta", `page hook disarmed (${reason})`);
    }
  };

  const onPageSwapped = async (msg: Record<string, unknown>) => {
    const armId = typeof msg.armId === "string" ? msg.armId : "";
    const p = await getPending();
    if (armId && p?.armId && armId !== p.armId) return;

    await setPendingRaw(null);
    // Start tracking the result while keeping the arm metadata available for
    // the automatic retry window.
    await setSwap({ at: Date.now() });
    await broadcastDisarm("swapped", true);

    ship(
      "meta",
      `swap consumed → cleared all armed frames (${formatBytes(Number(msg.bytes) || 0)}, ${String(msg.ct || "?")})`,
    );
  };

  const onPageSwapFailed = async (msg: Record<string, unknown>) => {
    const armId = typeof msg.armId === "string" ? msg.armId : "";
    const p = await getPending();
    if (armId && p?.armId && armId !== p.armId) return;
    const status = typeof msg.status === "number" ? msg.status : 0;
    const detail = typeof msg.detail === "string" ? msg.detail : "swapped upload failed";
    const s = (await getSwap()) ?? { at: Date.now() };
    await setSwap({ ...s, putStatus: status, detail });
    await setPendingRaw(null);
    ship("error", `SWAP FAILED: ${detail}`);
  };

  const onPageResult = async (msg: Record<string, unknown>) => {
    const step = msg.step === "validate" || msg.step === "save" || msg.step === "put" ? msg.step : "put";
    const status = typeof msg.status === "number" ? msg.status : 0;
    const ok = msg.ok === true;
    const detail = typeof msg.detail === "string" ? msg.detail : undefined;

    // Only track a flow that actually carried swapped bytes. A normal LinkedIn
    // upload also hits these endpoints; without liSwap there is nothing to show.
    const s = await getSwap();
    if (!s) return;

    if (step === "put") {
      await setSwap({ ...s, putStatus: status, ...(detail ? { detail } : {}) });
    } else if (step === "save") {
      await setSwap({ ...s, saveStatus: status, ...(detail ? { detail } : {}) });
      if (ok) {
        await setPendingRaw(null);
        ship("meta", "FLOW COMPLETE — save accepted. Hard-reload and verify the served image.");
      }
    }
  };

  const runDetached = (p: Promise<unknown>, label: string) => {
    void p.catch((e: any) => ship("error", `${label}: ${e?.message || String(e)}`));
  };

  // ---- side panel lifetime -------------------------------------------------------
  // The panel holds a port open while it's showing. Closing it clears the pending
  // file, so a swap can never be left waiting unnoticed.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== PANEL_PORT) return;
    session.set({ liPanelOpen: true, liPanelSeen: true }).catch(() => {});
    port.onDisconnect.addListener(async () => {
      session.set({ liPanelOpen: false }).catch(() => {});
      if (await getPending()) await clearPending("panel closed");
    });
  });

  // ---- message router ----------------------------------------------------------
  onRuntimeMessage(async (msg: any) => {
    const d = asRecord(msg);
    if (!d) return;

    // events from the page (main world → content script → here)
    if (d.__liRecon === true) {
      switch (d.kind) {
        case "cap":
          ship("cap", `captured ${String(d.capKind).toUpperCase()}`);
          break;
        case "armed":
          runDetached(onPageArmed(d), "armed handler");
          break;
        case "swapped":
          runDetached(onPageSwapped(d), "swapped handler");
          break;
        case "swap-failed":
          runDetached(onPageSwapFailed(d), "swap-failed handler");
          break;
        case "result":
          runDetached(onPageResult(d), "result handler");
          break;
        case "ready":
          ship("meta", "content bridge ready");
          break;
        default:
          ship(String(d.level === "warn" ? "warn" : d.level === "error" ? "error" : "log"), String(d.line ?? ""));
      }
      return;
    }

    // a LinkedIn frame just loaded: hand it the pending file, if any
    if (d.__liReconCmd === "hello") {
      const p = await getPending();
      if (!p || !p.b64) return null;
      const armId = p.armId || newId();
      if (!p.armId) await setPendingRaw({ ...p, armId });
      return { [TAGS.arm]: true, fileB64: p.b64, ct: p.ct, filename: p.name, armId };
    }

    // side panel: use this file for the next upload (or clear it)
    if (d.__liReconCmd === "setPending") {
      try {
        return await setPending(d.pending as Pending | null);
      } catch (e: any) {
        return { ok: false, error: String(e?.message || e) };
      }
    }
  });

  // ---- lifecycle ---------------------------------------------------------------
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") browser.tabs.create({ url: browser.runtime.getURL("/welcome.html") });
    // Extension updates invalidate old content scripts; never resurrect an arm
    // that the page hook can no longer see.
    void clearPending("extension installed/updated");
  });

  // Re-arm an already-open tab that just completed a full navigation while a
  // swap is pending. Without this, a reload silently loses the page-world buffer.
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== "complete") return;
    void (async () => {
      const p = await getPending();
      if (!p || !p.b64) return;
      if (!tab.url || !/^https?:\/\/[^/]*linkedin\.com\//i.test(tab.url)) return;
      const r = await sendToTab(tabId, armPayload(p));
      if (r.ok) ship("meta", `re-armed tab ${tabId} after navigation`);
      else ship("warn", `could not re-arm tab ${tabId}: ${r.error || "no ack"}`);
    })();
  });

  // Closing the last LinkedIn tab makes an armed buffer unclaimable.
  browser.tabs.onRemoved.addListener(() => {
    void (async () => {
      if (!(await getPending())) return;
      if ((await linkedinTabs()).length) return;
      await clearPending("no linkedin tabs");
    })();
  });

  // Remove a placeholder pending entry left by a file too large to persist.
  void (async () => {
    try {
      const p = await getPending();
      if (p && !p.b64) await setPendingRaw(null);
    } catch {
      /* first run / storage unavailable */
    }
  })();
});

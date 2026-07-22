// Background service worker:
//  - owns the WebSocket to the local log server (CSP/CORS-exempt context)
//  - tracks which capture steps have fired (mirrored to storage.session for the panel)
//  - routes replay commands from the side panel → the LinkedIn tab's content script
const WS_URL = "ws://127.0.0.1:8973";

export default defineBackground(() => {
  // open the side panel when the toolbar icon is clicked
  try { (browser as any).sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }); } catch {}

  // ---- WebSocket log sink --------------------------------------------------
  let ws: WebSocket | null = null;
  let connecting = false;
  const queue: string[] = [];
  const flush = () => { if (ws?.readyState === WebSocket.OPEN) while (queue.length) ws.send(queue.shift()!); };
  const connect = () => {
    if (connecting || ws?.readyState === WebSocket.OPEN) return;
    connecting = true;
    try { ws = new WebSocket(WS_URL); } catch { connecting = false; return; }
    ws.onopen = () => { connecting = false; queue.push(JSON.stringify({ t: Date.now(), kind: "meta", line: "── bg connected ──" })); flush(); };
    ws.onclose = () => { connecting = false; ws = null; };
    ws.onerror = () => { connecting = false; };
  };
  const ship = (payload: any) => { queue.push(JSON.stringify(payload)); if (ws?.readyState === WebSocket.OPEN) flush(); else connect(); };

  // ---- capture + arm state (for the side panel) ----------------------------
  const state = { validate: false, put: false, save: false };
  const pushState = () => { try { browser.storage.session.set({ liState: state }); } catch {} };
  const pushArmed = (armed: boolean) => { try { browser.storage.session.set({ liArmed: armed }); } catch {} };
  pushState(); pushArmed(false);

  // ---- message router ------------------------------------------------------
  browser.runtime.onMessage.addListener(async (msg: any) => {
    if (msg?.__liRecon === true) {
      if (msg.kind === "cap") {
        if (msg.capKind in state) { (state as any)[msg.capKind] = true; pushState(); }
        ship({ t: Date.now(), kind: "cap", line: `captured ${String(msg.capKind).toUpperCase()}` });
      } else if (msg.kind === "armed") {
        pushArmed(!!msg.armed);
        ship({ t: Date.now(), kind: "cap", line: `swap ${msg.armed ? "ARMED" : "disarmed"}` });
      } else if (msg.kind === "swapped") {
        // A frame consumed the swap. Broadcast a disarm to clear any sibling
        // frames/tabs still holding the (now stale) buffer, and reset panel state.
        pushArmed(false);
        browser.tabs.query({ url: "*://*.linkedin.com/*" }).then((tabs) => {
          for (const t of tabs) if (t.id != null) browser.tabs.sendMessage(t.id, { __liReconDisarm: true }).catch(() => {});
        });
        ship({ t: Date.now(), kind: "cap", line: "swap consumed → cleared all armed frames" });
      } else {
        ship({ t: Date.now(), kind: msg.kind || "log", line: msg.line ?? "" });
      }
      return;
    }
    // side panel arms/disarms the live body-swap.
    // Broadcast to EVERY frame of EVERY open LinkedIn tab: the upload PUT can fire
    // in any tab/frame (e.g. you edit the banner in the profile tab while the feed
    // tab is "active"), and the swap state is per-frame. One-shot means only the
    // frame that actually does the display PUT consumes it; the rest are harmless.
    if (msg?.__liReconCmd === "arm" || msg?.__liReconCmd === "disarm") {
      const tabs = await browser.tabs.query({ url: "*://*.linkedin.com/*" });
      const ids = tabs.map((t) => t.id).filter((id): id is number => id != null);
      if (!ids.length) return { ok: false, error: "no LinkedIn tab open" };
      const payload = msg.__liReconCmd === "arm"
        ? { __liReconArm: true, fileB64: msg.fileB64, ct: msg.ct }
        : { __liReconDisarm: true };
      let delivered = 0;
      for (const id of ids) {
        try {
          await browser.tabs.sendMessage(id, payload); // no frameId → all frames
          delivered++;
        } catch {
          // Orphaned content script (extension reloaded while tab stayed open).
          // Re-inject into all frames and retry once.
          try {
            await browser.scripting.executeScript({
              target: { tabId: id, allFrames: true },
              files: ["/content-scripts/content.js"],
            });
            await browser.tabs.sendMessage(id, payload);
            delivered++;
            ship({ t: Date.now(), kind: "cap", line: `re-injected content script into stale tab ${id}` });
          } catch { /* this tab is unreachable; try the others */ }
        }
      }
      if (!delivered) return { ok: false, error: "reload your LinkedIn tab, then re-arm" };
      ship({ t: Date.now(), kind: "cap", line: `${msg.__liReconCmd} broadcast to ${delivered}/${ids.length} LinkedIn tab(s)` });
      return { ok: true };
    }
    // side panel asks us to run a replay in the LinkedIn tab (legacy/advanced)
    if (msg?.__liReconCmd === "replay") {
      const tabs = await browser.tabs.query({ url: "*://*.linkedin.com/*" });
      const tab = tabs.find((t) => t.active) || tabs[0];
      if (!tab?.id) { ship({ t: Date.now(), kind: "cap", line: "replay: no LinkedIn tab found" }); return { ok: false, error: "no LinkedIn tab" }; }
      // frameId 0 = top frame only, so the replay runs ONCE (content script is in every iframe)
      await browser.tabs.sendMessage(tab.id, {
        __liReconReplay: true, mode: msg.mode, ct: msg.ct, saturation: msg.saturation, fileB64: msg.fileB64,
      }, { frameId: 0 });
      return { ok: true };
    }
    if (msg?.__liReconCmd === "reset") {
      state.validate = state.put = state.save = false; pushState();
      return { ok: true };
    }
  });

  connect();
});

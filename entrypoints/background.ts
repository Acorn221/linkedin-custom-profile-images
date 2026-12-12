// Background service worker:
//  - owns the WebSocket to the local log server (CSP/CORS-exempt context)
//  - mirrors the armed state to storage.session for the side panel
//  - broadcasts arm/disarm from the side panel to every LinkedIn frame
const WS_URL = "ws://127.0.0.1:8973";
const LI_TABS = "*://*.linkedin.com/*";

export default defineBackground(() => {
  // open the side panel when the toolbar icon is clicked
  browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  // ---- WebSocket log sink --------------------------------------------------
  let ws: WebSocket | null = null;
  let connecting = false;
  const queue: string[] = [];
  const flush = () => {
    if (ws?.readyState === WebSocket.OPEN) while (queue.length) ws.send(queue.shift()!);
  };
  const connect = () => {
    if (connecting || ws?.readyState === WebSocket.OPEN) return;
    connecting = true;
    try { ws = new WebSocket(WS_URL); } catch { connecting = false; return; }
    ws.onopen = () => { connecting = false; ship("meta", "── bg connected ──"); };
    ws.onclose = () => { connecting = false; ws = null; };
    ws.onerror = () => { connecting = false; };
  };
  const ship = (kind: string, line: string) => {
    queue.push(JSON.stringify({ t: Date.now(), kind, line }));
    if (ws?.readyState === WebSocket.OPEN) flush(); else connect();
  };

  // ---- helpers -------------------------------------------------------------
  const setArmed = (armed: boolean) => browser.storage.session.set({ liArmed: armed }).catch(() => {});
  const linkedinTabIds = async () =>
    (await browser.tabs.query({ url: LI_TABS })).map((t) => t.id).filter((id): id is number => id != null);

  // Send to every frame of a tab. If the content script is orphaned (extension
  // reloaded while the tab stayed open), re-inject into all frames and retry once.
  const sendToTab = async (tabId: number, payload: unknown) => {
    try {
      await browser.tabs.sendMessage(tabId, payload);
    } catch {
      await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["/content-scripts/content.js"],
      });
      await browser.tabs.sendMessage(tabId, payload);
      ship("cap", `re-injected content script into stale tab ${tabId}`);
    }
  };

  setArmed(false);

  // ---- message router ------------------------------------------------------
  browser.runtime.onMessage.addListener(async (msg: any) => {
    // events from the page (main world → content script → here)
    if (msg?.__liRecon === true) {
      switch (msg.kind) {
        case "cap":
          ship("cap", `captured ${String(msg.capKind).toUpperCase()}`);
          break;
        case "armed":
          setArmed(!!msg.armed);
          ship("cap", `swap ${msg.armed ? "ARMED" : "disarmed"}`);
          break;
        case "swapped": {
          // A frame consumed the swap. Disarm every sibling frame/tab still
          // holding the (now stale) buffer.
          setArmed(false);
          for (const id of await linkedinTabIds()) {
            browser.tabs.sendMessage(id, { __liReconDisarm: true }).catch(() => {});
          }
          ship("cap", "swap consumed → cleared all armed frames");
          break;
        }
        default:
          ship(msg.kind || "log", msg.line ?? "");
      }
      return;
    }

    // side panel arms/disarms the live body-swap. Broadcast to EVERY frame of
    // EVERY LinkedIn tab: the upload PUT can fire in any tab/frame, and swap
    // state is per-frame. It's one-shot, so only the frame that actually does
    // the display PUT consumes it.
    if (msg?.__liReconCmd === "arm" || msg?.__liReconCmd === "disarm") {
      const ids = await linkedinTabIds();
      if (!ids.length) return { ok: false, error: "no LinkedIn tab open" };
      const payload = msg.__liReconCmd === "arm"
        ? { __liReconArm: true, fileB64: msg.fileB64, ct: msg.ct }
        : { __liReconDisarm: true };
      const results = await Promise.allSettled(ids.map((id) => sendToTab(id, payload)));
      const delivered = results.filter((r) => r.status === "fulfilled").length;
      if (!delivered) return { ok: false, error: "reload your LinkedIn tab, then re-arm" };
      ship("cap", `${msg.__liReconCmd} broadcast to ${delivered}/${ids.length} LinkedIn tab(s)`);
      return { ok: true };
    }
  });

  connect();
});

// Background service worker:
//  - opens the welcome guide on install
//  - mirrors swap progress to storage.session for the side panel
//  - broadcasts arm/disarm from the side panel to every LinkedIn frame
//  - (dev builds only) streams logs to the local recon.log sink
import { LI_MATCH, PANEL_PORT, type SwapProgress } from "@/utils/shared";

const WS_URL = "ws://127.0.0.1:8973";

export default defineBackground(() => {
  // open the side panel when the toolbar icon is clicked
  browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") browser.tabs.create({ url: browser.runtime.getURL("/welcome.html") });
  });

  // ---- dev log sink ----------------------------------------------------------
  // Only in `wxt dev` builds (store builds have no loopback permission). Chrome
  // logs every refused connection and that can't be suppressed, so after a
  // failure we wait RETRY_MS before trying again instead of retrying per line.
  const RETRY_MS = 15_000;
  const MAX_QUEUE = 500;
  let ws: WebSocket | null = null;
  let connecting = false;
  let nextAttempt = 0;
  const queue: string[] = [];
  const flush = () => {
    if (ws?.readyState === WebSocket.OPEN) while (queue.length) ws.send(queue.shift()!);
  };
  const connect = () => {
    if (connecting || ws?.readyState === WebSocket.OPEN || Date.now() < nextAttempt) return;
    connecting = true;
    try { ws = new WebSocket(WS_URL); } catch { connecting = false; return; }
    ws.onopen = () => { connecting = false; ship("meta", "── bg connected ──"); };
    ws.onclose = () => { connecting = false; ws = null; nextAttempt = Date.now() + RETRY_MS; };
  };
  const ship = (kind: string, line: string) => {
    if (!import.meta.env.DEV) return;
    queue.push(JSON.stringify({ t: Date.now(), kind, line }));
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE); // sink not running: drop oldest
    if (ws?.readyState === WebSocket.OPEN) flush(); else connect();
  };

  // ---- state for the side panel ----------------------------------------------
  const setArmed = (armed: boolean) => browser.storage.session.set({ liArmed: armed }).catch(() => {});
  const getSwap = async () => (await browser.storage.session.get("liSwap")).liSwap as SwapProgress | undefined;
  const setSwap = (liSwap: SwapProgress | null) => browser.storage.session.set({ liSwap }).catch(() => {});

  // ---- tabs --------------------------------------------------------------------
  const linkedinTabIds = async () =>
    (await browser.tabs.query({ url: LI_MATCH })).map((t) => t.id).filter((id): id is number => id != null);

  // Send to every frame of a tab. If the content script is orphaned (extension
  // reloaded/updated while the tab stayed open), re-inject into all frames and retry once.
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

  // The side panel holds a port open while it's showing; the setup guide watches `liPanelOpen`.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== PANEL_PORT) return;
    browser.storage.session.set({ liPanelOpen: true, liPanelSeen: true }).catch(() => {});
    port.onDisconnect.addListener(() => browser.storage.session.set({ liPanelOpen: false }).catch(() => {}));
  });

  // ---- message router ----------------------------------------------------------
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

  // The side panel holds a port open while it's showing; the setup guide watches `liPanelOpen`.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== PANEL_PORT) return;
    browser.storage.session.set({ liPanelOpen: true, liPanelSeen: true }).catch(() => {});
    port.onDisconnect.addListener(() => browser.storage.session.set({ liPanelOpen: false }).catch(() => {}));
  });
          setSwap({ at: Date.now() });
          for (const id of await linkedinTabIds()) {
            browser.tabs.sendMessage(id, { __liReconDisarm: true }).catch(() => {});
          }
          ship("cap", "swap consumed → cleared all armed frames");
          break;
        }
        case "result": {
          // HTTP status of the upload PUT / save after a swap → panel progress
          const swap = await getSwap();
          if (!swap) break;
          if (msg.capKind === "put" && swap.putStatus == null) setSwap({ ...swap, putStatus: msg.status });
          if (msg.capKind === "save" && swap.putStatus != null) setSwap({ ...swap, saveStatus: msg.status });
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
      if (!ids.length) return { ok: false, error: "Open LinkedIn in a tab first." };
      const arm = msg.__liReconCmd === "arm";
      if (arm) setSwap(null);
      const payload = arm ? { __liReconArm: true, fileB64: msg.fileB64, ct: msg.ct } : { __liReconDisarm: true };
      const results = await Promise.allSettled(ids.map((id) => sendToTab(id, payload)));
      const delivered = results.filter((r) => r.status === "fulfilled").length;
      if (!delivered) return { ok: false, error: "Couldn't reach your LinkedIn tab. Reload it and try again." };
      ship("cap", `${msg.__liReconCmd} broadcast to ${delivered}/${ids.length} LinkedIn tab(s)`);
      return { ok: true };
    }
  });

  if (import.meta.env.DEV) connect();
});

// Background service worker:
//  - opens the setup guide on install
//  - holds the pending file (chosen in the side panel) and hands it to every
//    LinkedIn frame, including tabs that load later; clears it once used or
//    when the side panel closes
//  - mirrors upload progress to storage.session for the panel and guide
//  - (dev builds only) streams logs to the local recon.log sink
import { LI_MATCH, PANEL_PORT, type Pending, type SwapProgress } from "@/utils/shared";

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

  // ---- session state -----------------------------------------------------------
  // Kept in storage.session (not memory) because the service worker can be
  // stopped at any time; session storage survives that but not a browser restart.
  const session = browser.storage.session;
  const getPending = async () => ((await session.get("liPending")).liPending as Pending | undefined) ?? null;
  const getSwap = async () => ((await session.get("liSwap")).liSwap as SwapProgress | undefined) ?? null;
  const setSwap = (liSwap: SwapProgress | null) => session.set({ liSwap }).catch(() => {});

  // ---- tabs --------------------------------------------------------------------
  const linkedinTabIds = async () =>
    (await browser.tabs.query({ url: LI_MATCH })).map((t) => t.id).filter((id): id is number => id != null);

  // Send to every frame of a tab. If the content script is orphaned (extension
  // reloaded/updated while the tab stayed open), re-inject into all frames and retry once.
  const sendToTab = async (tabId: number, payload: unknown) => {
    try {
      await browser.tabs.sendMessage(tabId, payload);
    } catch {
      await browser.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["/content-scripts/content.js"] });
      await browser.tabs.sendMessage(tabId, payload);
      ship("cap", `re-injected content script into stale tab ${tabId}`);
    }
  };

  const armPayload = (p: Pending | null) =>
    p ? { __liReconArm: true, fileB64: p.b64, ct: p.ct } : { __liReconDisarm: true };

  // Broadcast to EVERY frame of EVERY LinkedIn tab: the upload can fire in any
  // tab/frame, and swap state is per-frame. It's one-shot, so only the frame
  // that actually does the display upload uses it.
  const broadcast = async (p: Pending | null) => {
    const ids = await linkedinTabIds();
    const results = await Promise.allSettled(ids.map((id) => sendToTab(id, armPayload(p))));
    ship("cap", `${p ? "arm" : "disarm"} → ${results.filter((r) => r.status === "fulfilled").length}/${ids.length} LinkedIn tab(s)`);
  };

  const setPending = async (p: Pending | null) => {
    await session.set({ liPending: p });
    if (p) await setSwap(null); // a new file starts a fresh attempt
    await broadcast(p);
  };

  // Start each browser session clean.
  session.set({ liPending: null }).catch(() => {});

  // ---- side panel lifetime -------------------------------------------------------
  // The panel holds a port open while it's showing. Closing it clears the pending
  // file, so a swap can never be left waiting unnoticed.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== PANEL_PORT) return;
    session.set({ liPanelOpen: true, liPanelSeen: true }).catch(() => {});
    port.onDisconnect.addListener(async () => {
      session.set({ liPanelOpen: false }).catch(() => {});
      if (await getPending()) setPending(null);
    });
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
          ship("cap", `frame ${msg.armed ? "armed" : "disarmed"}`);
          break;
        case "swapped":
          // One frame used the file: clear it everywhere and start tracking the result.
          await session.set({ liPending: null });
          await setSwap({ at: Date.now() });
          await broadcast(null);
          ship("cap", "swap used → cleared pending file");
          break;
        case "result": {
          // HTTP status of the upload / save after a swap → panel + guide progress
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

    // a LinkedIn frame just loaded: hand it the pending file, if any
    if (msg?.__liReconCmd === "hello") {
      const p = await getPending();
      return p ? armPayload(p) : null;
    }

    // side panel: use this file for the next upload (or clear it)
    if (msg?.__liReconCmd === "setPending") {
      await setPending(msg.pending ?? null);
      return { ok: true };
    }
  });

  if (import.meta.env.DEV) connect();
});

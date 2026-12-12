// Isolated-world bridge: main-world hook ⇄ (postMessage) ⇄ here ⇄ (runtime) ⇄ background.
export default defineContentScript({
  matches: ["*://*.linkedin.com/*"],
  runAt: "document_start", // hook fetch/XHR before LinkedIn's app boots
  async main() {
    // main world → background
    window.addEventListener("message", (e) => {
      const d: any = e.data;
      if (e.source !== window || !d) return;
      let msg: Record<string, unknown> | null = null;
      if (d.__liReconLog === true) msg = { kind: d.kind, line: d.line };
      else if (d.__liReconCap === true) msg = { kind: "cap", capKind: d.capKind };
      else if (d.__liReconArmed === true) msg = { kind: "armed", armed: d.armed };
      else if (d.__liReconSwapped === true) msg = { kind: "swapped" };
      else if (d.__liReconResult === true) msg = { kind: "result", capKind: d.capKind, status: d.status };
      if (!msg) return;
      // SW asleep / extension context invalidated (throws sync or rejects)
      try { browser.runtime.sendMessage({ __liRecon: true, ...msg }).catch(() => {}); } catch {}
    });

    // background → main world
    const toPage = (msg: any) => {
      if (msg?.__liReconArm === true) {
        window.postMessage({ __liReconArm: true, fileB64: msg.fileB64, ct: msg.ct }, "*");
      } else if (msg?.__liReconDisarm === true) {
        window.postMessage({ __liReconDisarm: true }, "*");
      }
    };
    browser.runtime.onMessage.addListener(toPage);

    await injectScript("/injected.js", { keepInDom: true });

    // hook is live: pick up a file chosen before this page loaded
    try { toPage(await browser.runtime.sendMessage({ __liReconCmd: "hello" })); } catch {}
  },
});

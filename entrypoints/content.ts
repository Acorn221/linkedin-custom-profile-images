export default defineContentScript({
  matches: ["*://*.linkedin.com/*"],
  runAt: "document_start", // hook fetch before LinkedIn's app boots
  async main() {
    // main-world hook → (postMessage) → here → (runtime) → background SW
    window.addEventListener("message", (e) => {
      const d: any = e.data;
      if (e.source !== window || !d) return;
      try {
        if (d.__liReconLog === true) {
          browser.runtime.sendMessage({ __liRecon: true, kind: d.kind, line: d.line });
        } else if (d.__liReconCap === true) {
          browser.runtime.sendMessage({ __liRecon: true, kind: "cap", capKind: d.capKind });
        } else if (d.__liReconArmed === true) {
          browser.runtime.sendMessage({ __liRecon: true, kind: "armed", armed: d.armed });
        } else if (d.__liReconSwapped === true) {
          browser.runtime.sendMessage({ __liRecon: true, kind: "swapped" });
        }
      } catch { /* SW asleep / context invalidated */ }
    });

    // side panel → background → here → main world
    browser.runtime.onMessage.addListener((msg: any) => {
      if (msg?.__liReconArm === true) {
        window.postMessage({ __liReconArm: true, fileB64: msg.fileB64, ct: msg.ct }, "*");
      } else if (msg?.__liReconDisarm === true) {
        window.postMessage({ __liReconDisarm: true }, "*");
      } else if (msg?.__liReconReplay === true) {
        window.postMessage(
          { __liReconReplay: true, mode: msg.mode, ct: msg.ct, saturation: msg.saturation, fileB64: msg.fileB64 },
          "*",
        );
      }
    });

    console.log("[li-recon] content script: injecting main-world hook…");
    await injectScript("/injected.js", { keepInDom: true });
    console.log("[li-recon] main-world hook injected.");
  },
});

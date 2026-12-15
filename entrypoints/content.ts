// Isolated-world bridge between the MAIN-world hook and the extension.
//
//   page hook  --window.postMessage-->  this  --runtime.sendMessage-->  SW
//   SW  --tabs.sendMessage-->  this  --window.postMessage-->  page hook
//
// It also acknowledges arm commands only after the page hook confirms it has
// the bytes, so "tab open but hook dead" is detectable and recoverable.
import { LIMITS, TAGS, asRecord, newId } from "@/utils/protocol";
import { onRuntimeMessage as listen } from "@/utils/messaging";

export default defineContentScript({
  matches: ["*://*.linkedin.com/*"],
  runAt: "document_start",
  allFrames: true,
  main() {
    const w = window as any;
    // A previous content-script instance survives an extension reload with
    // dead browser APIs (and its window guard would block re-injection). Tear
    // its listeners down and install fresh ones instead of bailing out.
    try {
      w.__liReconBridgeCleanup?.();
    } catch {
      /* old instance already broken */
    }

    const ORIGIN = location.origin && location.origin !== "null" ? location.origin : "*";

    const post = (msg: unknown) => {
      try {
        window.postMessage(msg, ORIGIN);
      } catch {
        /* page torn down */
      }
    };

    const alive = (): boolean => {
      try {
        return !!browser.runtime?.id;
      } catch {
        return false;
      }
    };

    const toBg = (payload: Record<string, unknown>) => {
      if (!alive()) return;
      try {
        // Fire-and-forget: the SW may be asleep or the context invalidated.
        void browser.runtime.sendMessage({ __liRecon: true, ...payload }).catch(() => {});
      } catch {
        /* extension reloaded underneath this tab */
      }
    };

    // ---- flood guard ------------------------------------------------------
    // A page that loops on a classified endpoint (or a hostile script spamming
    // our tag) must not turn into an infinite SW wake-up loop.
    let budgetStart = 0;
    let budgetUsed = 0;
    let dropped = 0;
    const allow = (): boolean => {
      const now = Date.now();
      if (now - budgetStart > LIMITS.bridgeWindowMs) {
        if (dropped) {
          toBg({ kind: "log", line: `[bridge] dropped ${dropped} message(s) (flood guard)`, level: "warn" });
          dropped = 0;
        }
        budgetStart = now;
        budgetUsed = 0;
      }
      budgetUsed++;
      if (budgetUsed > LIMITS.bridgeBudget) {
        dropped++;
        return false;
      }
      return true;
    };

    // ---- page → background ------------------------------------------------
    const pendingArms = new Map<string, (result: { ok: boolean; armId?: string; error?: string }) => void>();

    const settleArm = (armId: string, result: { ok: boolean; error?: string }) => {
      const ack = pendingArms.get(armId);
      if (!ack) return;
      pendingArms.delete(armId);
      ack(result);
    };

    const onWindowMessage = (e: MessageEvent) => {
      if (e.source !== window) return;
      // Same-window messages always carry the page origin; "null" happens in
      // sandboxed iframes. Reject anything else outright.
      if (e.origin && e.origin !== location.origin && e.origin !== "null") return;
      const d = asRecord(e.data);
      if (!d) return;

      try {
        if (d[TAGS.log] === true) {
          if (typeof d.line !== "string" || !allow()) return;
          toBg({ kind: "log", line: d.line, level: d.level === "warn" || d.level === "error" ? d.level : "info" });
        } else if (d[TAGS.cap] === true) {
          if (typeof d.capKind === "string" && allow()) toBg({ kind: "cap", capKind: d.capKind });
        } else if (d[TAGS.armed] === true) {
          const armId = typeof d.armId === "string" ? d.armId : "";
          const armed = d.armed === true;
          if (armId && armed) settleArm(armId, { ok: true });
          if (armId && !armed && d.reason === "error") {
            settleArm(armId, { ok: false, error: typeof d.error === "string" ? d.error : "page hook rejected the arm" });
          }
          if (allow()) {
            toBg({
              kind: "armed",
              armed,
              armId,
              reason: typeof d.reason === "string" ? d.reason : "",
              error: typeof d.error === "string" ? d.error : undefined,
            });
          }
        } else if (d[TAGS.swapped] === true) {
          if (!allow()) return;
          toBg({
            kind: "swapped",
            armId: typeof d.armId === "string" ? d.armId : "",
            bytes: typeof d.bytes === "number" ? d.bytes : undefined,
            ct: typeof d.ct === "string" ? d.ct : undefined,
            url: typeof d.url === "string" ? d.url : undefined,
          });
        } else if (d[TAGS.swapFailed] === true) {
          if (!allow()) return;
          toBg({
            kind: "swap-failed",
            armId: typeof d.armId === "string" ? d.armId : "",
            status: typeof d.status === "number" ? d.status : null,
            detail: typeof d.detail === "string" ? d.detail : undefined,
          });
        } else if (d[TAGS.result] === true) {
          if (!allow()) return;
          toBg({
            kind: "result",
            step: d.step,
            status: typeof d.status === "number" ? d.status : null,
            ok: d.ok === true,
            detail: typeof d.detail === "string" ? d.detail : undefined,
          });
        }
      } catch {
        /* never let bridge errors break the page */
      }
    };
    window.addEventListener("message", onWindowMessage);

    // ---- background → page ------------------------------------------------
    const armFromBackground = (msg: Record<string, unknown>) => {
      const armId = typeof msg.armId === "string" && msg.armId ? msg.armId : newId();
      const fileB64 = typeof msg.fileB64 === "string" ? msg.fileB64 : "";
      if (!fileB64) return Promise.resolve({ ok: false, armId, error: "no file bytes" });
      const filename = typeof msg.filename === "string" ? msg.filename : msg.name;
      return new Promise<{ ok: boolean; armId?: string; error?: string }>((resolve) => {
        const timer = setTimeout(() => {
          pendingArms.delete(armId);
          const error = "page hook did not acknowledge — reload the LinkedIn tab";
          // Tell the background the hook did not answer so it can surface or
          // clear the pending state instead of waiting forever.
          toBg({ kind: "armed", armed: false, armId, reason: "error", error });
          resolve({ ok: false, armId, error });
        }, LIMITS.ackTimeoutMs);
        const prev = pendingArms.get(armId);
        pendingArms.set(armId, (result) => {
          clearTimeout(timer);
          // A previous arm with the same id never got an ack; resolve it too.
          prev?.({ ok: false, armId, error: "superseded by a newer arm" });
          resolve(result);
        });
        post({ [TAGS.arm]: true, fileB64, ct: msg.ct, filename, armId });
      });
    };

    const onRuntimeMessage = (msg: any) => {
      const d = asRecord(msg);
      if (!d) return;

      try {
        if (d[TAGS.ping] === true) {
          // Lets the SW check for a living bridge before re-injecting scripts.
          return Promise.resolve({ ok: true, bridge: true, top: window === window.top });
        }
        if (d[TAGS.arm] === true) {
          return armFromBackground(d);
        }
        if (d[TAGS.disarm] === true) {
          post({ [TAGS.disarm]: true, reason: d.reason || "user", keepRetry: d.keepRetry === true });
          return Promise.resolve({ ok: true });
        }
        if (d[TAGS.replay] === true) {
          if (!import.meta.env.DEV) return Promise.resolve({ ok: false, error: "replay is dev-only" });
          post({
            [TAGS.replay]: true,
            mode: d.mode,
            ct: d.ct,
            saturation: d.saturation,
            fileB64: d.fileB64,
          });
          return Promise.resolve({ ok: true });
        }
      } catch {
        return Promise.resolve({ ok: false, error: "bridge failed to forward message" });
      }
      return undefined;
    };
    const stopRuntimeListener = listen(onRuntimeMessage);

    w.__liReconBridgeCleanup = () => {
      window.removeEventListener("message", onWindowMessage);
      stopRuntimeListener();
    };

    // A tab that loads while a file is already pending asks the SW for it.
    // The MAIN-world hook is a manifest content script, so it is installed
    // before the page can capture the native fetch/XHR.
    void (async () => {
      try {
        const pending = await browser.runtime.sendMessage({ __liReconCmd: "hello" });
        const d = asRecord(pending);
        if (d && d[TAGS.arm] === true) await armFromBackground(d);
      } catch {
        /* SW asleep or no pending file */
      }
    })();

    if (window === window.top) {
      toBg({ kind: "ready", top: true });
      console.log("[animated-avatar] bridge ready; page hook is a MAIN-world content script");
    }
  },
});

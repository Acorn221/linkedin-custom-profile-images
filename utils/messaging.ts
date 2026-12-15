// runtime.onMessage, written to work on every Chrome the extension supports.
//
// Chrome sends a listener's Promise as the reply only from version 148. Older
// builds close the channel unless the listener returns literal `true` and
// calls sendResponse later. Every async handler therefore goes through this
// shim: the arm acknowledgement (content script → service worker) must not
// depend on the user's Chrome being new enough.
import { browser } from "wxt/browser";

type Handler = (msg: any, sender: unknown) => Promise<unknown> | undefined | void;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Register a handler; returns a function that removes it. */
export function onRuntimeMessage(handler: Handler): () => void {
  const listener = (msg: any, sender: unknown, sendResponse: (r: unknown) => void): boolean | undefined => {
    let result: Promise<unknown> | undefined | void;
    try {
      result = handler(msg, sender);
    } catch (e) {
      sendResponse({ ok: false, error: errorText(e) });
      return undefined;
    }
    if (result == null) return undefined; // not ours: let another listener answer
    result.then(sendResponse, (e) => sendResponse({ ok: false, error: errorText(e) }));
    return true; // keep the port open until sendResponse runs
  };
  browser.runtime.onMessage.addListener(listener as any);
  return () => {
    try {
      browser.runtime.onMessage.removeListener(listener as any);
    } catch {
      /* extension reloaded underneath this tab */
    }
  };
}

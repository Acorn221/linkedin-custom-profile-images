import { defineConfig } from "wxt";
import { startLogServer } from "./log-server.mjs";

let logServer: Awaited<ReturnType<typeof startLogServer>> = null;

// The page hook is a MAIN-world content script (entrypoints/injected.content.ts),
// so Chrome installs it before the page can capture the native fetch/XHR.
export default defineConfig({
  manifest: ({ mode }) => ({
    // Store name + summary per locale, from public/_locales (see store/LISTING.md, "Search").
    default_locale: "en",
    name: "__MSG_extName__",
    short_name: "Animated Avatar",
    description: "__MSG_extDescription__",
    // MAIN-world content scripts need Chrome 111; the side panel API needs 114.
    minimum_chrome_version: "114",
    permissions: ["storage", "sidePanel", "scripting"],
    action: { default_title: "Animated Avatar for LinkedIn" },
    side_panel: { default_path: "sidepanel.html" },
    host_permissions: [
      "*://*.linkedin.com/*",
      // dev only: lets the background SW reach the recon.log sink (log-server.mjs, :8973)
      ...(mode === "development" ? ["ws://127.0.0.1/*", "ws://localhost/*"] : []),
    ],
  }),
  // don't auto-launch a browser on `wxt dev`; load .output/chrome-mv3-dev yourself
  webExt: { disabled: true },
  // `wxt dev` runs the recon.log sink too, so the background's WebSocket has
  // something to connect to (otherwise Chrome logs ERR_CONNECTION_REFUSED).
  hooks: {
    "server:started": async () => { logServer = await startLogServer(); },
    "server:closed": () => { logServer?.close(); logServer = null; },
  },
});

import { defineConfig } from "wxt";

// injected.js runs in the MAIN world so it can hook the page's real fetch/XHR.
export default defineConfig({
  manifest: {
    name: "LI PFP Recon",
    description: "Swap your own image bytes into LinkedIn's profile photo / banner upload.",
    permissions: ["storage", "sidePanel", "tabs", "scripting"],
    action: { default_title: "LI PFP Recon" },
    side_panel: { default_path: "sidepanel.html" },
    host_permissions: [
      "*://*.linkedin.com/*",
      // loopback entries let the background SW reach the log sink (log-server.mjs, :8973)
      "ws://127.0.0.1/*",
      "ws://localhost/*",
    ],
    web_accessible_resources: [
      { resources: ["injected.js"], matches: ["*://*.linkedin.com/*"] },
    ],
  },
  // don't auto-launch a browser on `wxt dev`; load .output/chrome-mv3 yourself
  webExt: { disabled: true },
});

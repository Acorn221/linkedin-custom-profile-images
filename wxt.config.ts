import { defineConfig } from "wxt";

// LinkedIn pfp-pipeline recon extension.
// injected.js runs in the MAIN world so it can hook the page's real window.fetch.
export default defineConfig({
  manifest: {
    name: "LI PFP Recon",
    description: "Capture & replay the LinkedIn profile-photo validate/PUT/save flow.",
    permissions: ["storage", "sidePanel", "tabs", "scripting"],
    action: { default_title: "LI PFP Recon" },
    side_panel: { default_path: "sidepanel.html" },
    // loopback entries let the background SW open the WS log socket on newer Chrome
    host_permissions: [
      "*://*.linkedin.com/*",
      "ws://127.0.0.1/*",
      "ws://localhost/*", // log sink on :8973 (background SW → recon.log)
    ],
    web_accessible_resources: [
      {
        resources: ["injected.js"],
        matches: ["*://*.linkedin.com/*"],
      },
    ],
  },
    runner: {
    disabled: true,
  },

});

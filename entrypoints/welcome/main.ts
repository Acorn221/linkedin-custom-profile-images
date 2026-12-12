// Welcome page: a live setup guide. Each step ticks itself off from real state
// (toolbar pin, side panel open, profile tab, chosen file, upload result),
// so the user never has to click "next".
import "@/assets/ui.css";
import { LI_PROFILE_MATCH, type PickedFile, type SwapProgress } from "@/utils/shared";
import { goToProfile, openProfile } from "@/utils/tabs";

// ---- state ---------------------------------------------------------------------
const state = {
  pinned: false,
  pinSkipped: localStorage.getItem("pinSkipped") === "1",
  panelOpen: false,
  panelSeen: false,
  profileOpen: false,
  picked: null as PickedFile | null,
  pending: false,
  swap: null as SwapProgress | null,
};

const failed = (s?: number) => s != null && (s === 0 || s >= 400);
const saved = (s: SwapProgress | null) => s?.saveStatus != null && !failed(s.saveStatus);

// ---- tiny DOM helpers ---------------------------------------------------------
type Child = Node | string;
function h(tag: string, cls = "", ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children);
  return e;
}
const icon = (name: string) => h("span", `icon i-${name}`);
const button = (label: string, iconName: string, onClick: () => void, primary = false) => {
  const b = h("button", `btn${primary ? " btn-primary" : ""}`, icon(iconName), label) as HTMLButtonElement;
  b.onclick = onClick;
  return b;
};
const link = (label: string, iconName: string, href: string) => {
  const a = h("a", "btn btn-sm", icon(iconName), label) as HTMLAnchorElement;
  a.href = href;
  a.download = "";
  return a;
};
const callout = (tone: "ok" | "warn" | "bad" | "info", title: string, body: string, busy = false) =>
  h("div", `callout callout-${tone}`,
    busy ? h("span", "spinner") : icon({ ok: "check", warn: "alert", bad: "x", info: "info" }[tone]),
    h("div", "", h("div", "callout-title", title), h("div", "callout-body", body)));
const p = (...c: Child[]) => h("p", "", ...c);
const skip = () => {
  const b = h("button", "btn btn-ghost btn-sm", "Skip this step") as HTMLButtonElement;
  b.onclick = () => { localStorage.setItem("pinSkipped", "1"); state.pinSkipped = true; render(); };
  return b;
};
const b = (t: string) => h("b", "", t);
const puzzle = () => h("span", "kbd-icon", icon("puzzle"));

// sidePanel.open() must run synchronously inside the click (user gesture), so
// look up the window id up front rather than awaiting it in the handler.
let windowId: number | undefined;
browser.windows.getCurrent().then((w) => { windowId = w.id; });
const openPanel = () => { if (windowId != null) browser.sidePanel.open({ windowId }).catch(() => {}); };

// ---- steps ---------------------------------------------------------------------
type Step = {
  title: string;
  optional?: boolean;
  done: () => boolean;
  /** shown once done, only when it tells the user something new */
  doneText?: () => string;
  /** shown while this is the current step */
  body: () => Child[];
};

const steps: Step[] = [
  {
    title: "Pin it to your toolbar",
    optional: true,
    done: () => state.pinned || state.pinSkipped,
    body: () => [
      p("Click ", puzzle(), " in Chrome's toolbar, then the pin next to ", b("Animated Avatar"), "."),
      h("div", "actions", skip()),
    ],
  },
  {
    title: "Open the side panel",
    done: () => state.panelSeen,
    body: () => [h("div", "actions", button("Open the side panel", "panel", openPanel, true))],
  },
  {
    title: "Open your LinkedIn profile",
    done: () => state.profileOpen,
    body: () => [h("div", "actions", button("Open my LinkedIn profile", "external", goToProfile, true))],
  },
  {
    title: "Choose your image",
    done: () => !!state.picked?.ok || state.pending || !!state.swap,
    doneText: () => (state.picked ? `${state.picked.name} · ${state.picked.label}` : ""),
    body: () => [
      p("In the side panel, choose an ", b("animated GIF"), " or an ", b("HDR PNG"), "."),
      ...(state.picked && !state.picked.ok
        ? [callout("warn", `${state.picked.name} won't work`, "Use an animated GIF or a PNG.")]
        : []),
      h("div", "actions",
        link("Sample GIF", "download", "/examples/example-animated.gif"),
        link("Sample HDR PNG", "download", "/examples/example-hdr.png")),
    ],
  },
  {
    title: "Change your photo on LinkedIn",
    done: () => saved(state.swap),
    body: () => {
      const s = state.swap;
      const how = h("ol", "how",
        h("li", "", "Click your profile photo."),
        h("li", "", "Click ", b("Update"), " ", icon("camera"), "."),
        h("li", "", "Upload ", h("em", "", "any"), " image. The same file is fine."),
        h("li", "", "Ignore the preview and click ", b("Save"), "."));
      const keep = p(h("span", "muted small", "Keep the side panel open until you've saved."));
      const go = h("div", "actions", button("Open my LinkedIn profile", "external", goToProfile));
      if (!s) return [how, go, keep];
      if (failed(s.putStatus)) return [how, callout("bad", "LinkedIn rejected the upload", `HTTP ${s.putStatus || "error"}. Choose a GIF or PNG under 5 MB in the side panel and try again.`)];
      if (failed(s.saveStatus)) return [how, callout("bad", "LinkedIn couldn't save it", `HTTP ${s.saveStatus || "error"}. Choose your file again in the side panel and retry.`)];
      if (s.putStatus != null) return [how, callout("info", "Uploaded", "Click Save on LinkedIn to finish.")];
      return [how, callout("info", "Uploading your file…", "Keep the LinkedIn tab open.", true)];
    },
  },
];

// ---- render --------------------------------------------------------------------
const wizard = document.getElementById("wizard")!;
const allSet = document.getElementById("allSet")!;
const bar = document.getElementById("progressBar")!;
const progressText = document.getElementById("progressText")!;
const progress = bar.parentElement!;

function render() {
  const done = steps.map((s) => s.done());
  const current = done.indexOf(false); // -1 = all done
  const count = done.filter(Boolean).length;

  bar.style.width = `${(count / steps.length) * 100}%`;
  progress.setAttribute("aria-valuenow", String(count));
  progressText.textContent = current === -1 ? "All done" : `${count} of ${steps.length} done`;

  wizard.replaceChildren(...steps.map((step, i) => {
    const status = done[i] ? "done" : i === current ? "active" : "later";
    const head = h("div", "step-head",
      h("span", "step-num", h("span", "", String(i + 1))),
      h("h3", "step-title", step.title),
      ...(step.optional && !done[i] ? [h("span", "step-tag", "Optional")] : []));
    const li = h("li", `card step is-${status}`, head);
    if (status === "active") li.append(h("div", "step-body", ...step.body()));
    else if (status === "done") { const t = step.doneText?.(); if (t) li.append(h("div", "step-body", t)); }
    if (status === "active") li.setAttribute("aria-current", "step");
    return li;
  }));

  allSet.hidden = current !== -1;
  if (current === -1) {
    const c = callout("ok", "Your new photo is live", "It can take a minute to show up everywhere.");
    c.querySelector(".callout-body")!.after(h("div", "", button("See my profile", "external", openProfile, true)));
    allSet.replaceChildren(c);
  }
}

// ---- live inputs --------------------------------------------------------------------
async function checkPinned() {
  try { state.pinned = (await browser.action.getUserSettings()).isOnToolbar; } catch {}
  render();
}
async function checkProfile() {
  state.profileOpen = (await browser.tabs.query({ url: LI_PROFILE_MATCH })).length > 0;
  render();
}

browser.action.onUserSettingsChanged?.addListener(() => checkPinned());
document.addEventListener("visibilitychange", () => { if (!document.hidden) { checkPinned(); checkProfile(); } });
browser.tabs.onUpdated.addListener((_id, info) => { if (info.url || info.status === "complete") checkProfile(); });
browser.tabs.onRemoved.addListener(() => checkProfile());

const KEYS = ["liPanelOpen", "liPanelSeen", "liPicked", "liPending", "liSwap"] as const;
const apply = (s: Record<string, any>) => {
  if ("liPanelOpen" in s) state.panelOpen = !!s.liPanelOpen;
  if ("liPanelSeen" in s) state.panelSeen = !!s.liPanelSeen;
  if ("liPicked" in s) state.picked = s.liPicked ?? null;
  if ("liPending" in s) state.pending = !!s.liPending;
  if ("liSwap" in s) state.swap = s.liSwap ?? null;
  render();
};
browser.storage.session.get([...KEYS]).then(apply);
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "session") return;
  apply(Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.newValue])));
});

render();
checkPinned();
checkProfile();

// Side panel: choose an image, then change your photo on LinkedIn normally.
// Choosing a usable file makes the next photo/banner upload use it (the
// background hands it to every LinkedIn frame); closing the panel clears it.
import "@/assets/ui.css";
import { LI_MATCH, PANEL_PORT, type Pending, type PickedFile, type SwapProgress } from "@/utils/shared";
import { checks, sniff, type Sniffed } from "@/utils/sniff";
import { goToProfile, openProfile } from "@/utils/tabs";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  noTab: $("noTab"), openProfile: $<HTMLButtonElement>("openProfile"), result: $("result"),
  s1: $("s1"), s2: $("s2"), remove: $<HTMLButtonElement>("remove"), keepOpen: $("keepOpen"),
  drop: $<HTMLButtonElement>("drop"), file: $<HTMLInputElement>("file"), preview: $<HTMLImageElement>("preview"),
  thumbIcon: $("thumbIcon"), dropTitle: $("dropTitle"), dropSub: $("dropSub"), checks: $<HTMLUListElement>("checks"),
  waiting: $("waiting"), waitingText: $("waitingText"),
  mime: $<HTMLSelectElement>("mime"),
};

// ---- state -------------------------------------------------------------------
let file: { b64: string; name: string; sniffed: Sniffed; blocked: boolean } | null = null;
let pendingName: string | null = null; // the file the next upload will use (from the background)
let swap: SwapProgress | null = null;
let hasTab = true;
let error: string | null = null;

// Content-Type sent with the swapped upload: the Advanced override, else what the bytes really are.
const effectiveCT = () => els.mime.value || file?.sniffed.mime || "application/octet-stream";

// ---- render ------------------------------------------------------------------
function el(tag: string, className = "", text = "") {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}
const icon = (name: string) => el("span", `icon i-${name}`);

type Tone = "ok" | "warn" | "bad" | "info";
const TONE_ICON: Record<Tone, string> = { ok: "check", warn: "alert", bad: "x", info: "info" };

function renderResult() {
  const r = els.result;
  r.replaceChildren();
  r.hidden = !swap && !error;
  const show = (tone: Tone, title: string, body: string, opts: { busy?: boolean; action?: [string, string, () => void] } = {}) => {
    r.className = `callout callout-${tone}`;
    const text = el("div");
    text.append(el("div", "callout-title", title), el("div", "callout-body", body));
    if (opts.action) {
      const [label, iconName, onClick] = opts.action;
      const b = el("button", "btn btn-sm");
      b.append(icon(iconName), label);
      b.onclick = onClick;
      text.append(b);
    }
    r.append(opts.busy ? el("span", "spinner") : icon(TONE_ICON[tone]), text);
  };
  if (error) return show("bad", "Something went wrong", error);
  if (!swap) return;
  const failed = (s?: number) => s != null && (s === 0 || s >= 400);
  const code = (s?: number) => (s ? `HTTP ${s}` : "Network error");
  if (failed(swap.putStatus)) {
    show("bad", "LinkedIn rejected the upload", `${code(swap.putStatus)}. Choose a GIF or PNG under 5 MB and try again.`);
  } else if (failed(swap.saveStatus)) {
    show("bad", "LinkedIn couldn't save it", `${code(swap.saveStatus)}. Choose your file again and retry.`);
  } else if (swap.saveStatus != null) {
    show("ok", "Your new photo is live", "It can take a minute to show up everywhere.", { action: ["See my profile", "external", openProfile] });
  } else if (swap.putStatus != null) {
    show("info", "Uploaded", "Click Save on LinkedIn to finish.");
  } else {
    show("info", "Uploading your file…", "Keep the LinkedIn tab open.", { busy: true });
  }
}

function render() {
  const ready = !!pendingName;

  els.noTab.hidden = hasTab;
  const step = (e: HTMLElement, state: "active" | "done" | "later") => { e.className = `card step is-${state}`; };
  step(els.s1, ready ? "done" : "active");
  step(els.s2, ready ? "active" : "later");

  // A failed arm keeps the file selected but cannot deliver it; showing the
  // "next upload will use…" promise next to the error would be misleading.
  els.waiting.hidden = els.keepOpen.hidden = !ready || !!error;
  els.waitingText.textContent = `Your next upload will use ${pendingName ?? "your file"}`;
  els.remove.hidden = !file;

  renderResult();
}

// Tell the background which file (if any) the next upload should use.
async function sync() {
  const pending: Pending | null = file && !file.blocked ? { b64: file.b64, ct: effectiveCT(), name: file.name } : null;
  try {
    const res: any = await browser.runtime.sendMessage({ __liReconCmd: "setPending", pending });
    if (res && res.ok === false) error = res.error || "Could not arm the file";
    else error = null;
  } catch (e: any) {
    error = e?.message || String(e);
  }
  render();
}

function clearFile() {
  file = null;
  if (els.preview.src) URL.revokeObjectURL(els.preview.src);
  els.preview.removeAttribute("src");
  els.preview.hidden = true;
  els.thumbIcon.hidden = false;
  els.checks.replaceChildren();
  els.dropTitle.textContent = "Drop a GIF or PNG here";
  els.dropSub.textContent = "or click to browse";
}

// ---- LinkedIn tab presence ---------------------------------------------------------
async function checkTabs() {
  hasTab = (await browser.tabs.query({ url: LI_MATCH })).length > 0;
  render();
}
browser.tabs.onUpdated.addListener((_id, info) => { if (info.url || info.status === "complete") checkTabs(); });
browser.tabs.onRemoved.addListener(() => checkTabs());

els.openProfile.onclick = () => goToProfile();
// a real link (so it can be middle-clicked), but by default switch to an open profile tab
document.getElementById("goProfile")!.onclick = (e) => { e.preventDefault(); goToProfile(); };

// ---- shared state from the background (survives the panel closing) -------------------
browser.storage.session.get(["liPending", "liSwap"]).then((s) => {
  pendingName = (s.liPending as Pending | null)?.name ?? null;
  swap = (s.liSwap as SwapProgress) ?? null;
  render();
});
browser.storage.onChanged.addListener((c, area) => {
  if (area !== "session") return;
  if ("liPending" in c) pendingName = (c.liPending.newValue as Pending | null)?.name ?? null;
  if ("liSwap" in c) {
    swap = (c.liSwap.newValue as SwapProgress) ?? null;
    error = null;
    if (swap && !pendingName) clearFile(); // used: ready for another go
  }
  render();
});

// ---- file picking ------------------------------------------------------------
// Runtime messages are JSON-serialised, so bytes travel as base64.
// Chunked so multi-MB files don't build a giant string one char at a time.
function toBase64(u: Uint8Array) {
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}

const imageSize = (url: string) =>
  new Promise<[number, number]>((resolve) => {
    const img = new Image();
    img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
    img.onerror = () => resolve([0, 0]);
    img.src = url;
  });

async function pick(f: File) {
  const u = new Uint8Array(await f.arrayBuffer());
  const sniffed = sniff(u);
  if (els.preview.src) URL.revokeObjectURL(els.preview.src);
  const url = URL.createObjectURL(f);
  const [w, h] = await imageSize(url);
  els.preview.src = url;
  els.preview.hidden = !w;
  els.thumbIcon.hidden = !!w;

  const list = checks(sniffed, u.length, w, h);
  els.checks.replaceChildren(...list.map((c) => {
    const li = el("li", c.tone);
    li.append(icon(TONE_ICON[c.tone]), el("span", "", c.text));
    return li;
  }));
  els.dropTitle.textContent = f.name;
  els.dropSub.textContent = `${sniffed.label} · ${(u.length / 1024).toFixed(0)} KB · click to change`;

  file = { b64: toBase64(u), name: f.name, sniffed, blocked: list.some((c) => c.tone === "bad") && !els.mime.value };
  error = null;
  render();
  const liPicked: PickedFile = { name: f.name, label: sniffed.label, ok: !file.blocked };
  browser.storage.session.set({ liPicked }).catch(() => {});
  sync();
}

els.drop.onclick = () => els.file.click();
els.file.onchange = () => { const f = els.file.files?.[0]; if (f) pick(f); els.file.value = ""; };
els.drop.ondragover = (e) => { e.preventDefault(); els.drop.classList.add("is-over"); };
els.drop.ondragleave = () => els.drop.classList.remove("is-over");
els.drop.ondrop = (e) => {
  e.preventDefault();
  els.drop.classList.remove("is-over");
  const f = e.dataTransfer?.files[0];
  if (f) pick(f);
};

// Advanced override: experimenters may knowingly send an unsupported format.
els.mime.onchange = () => {
  if (!file) return;
  file.blocked = !els.mime.value && checks(file.sniffed, 0, 0, 0).some((c) => c.tone === "bad");
  sync();
};

els.remove.onclick = () => { clearFile(); sync(); render(); };

checkTabs();

// let the background (and the setup guide) know the panel is open
browser.runtime.connect({ name: PANEL_PORT });

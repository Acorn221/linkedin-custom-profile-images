// Side panel: pick an image, arm the swap, then change your photo on LinkedIn
// normally. The main-world hook replaces the upload's body with your file.
import "@/assets/ui.css";
import { LI_MATCH, PANEL_PORT, type PickedFile, type SwapProgress } from "@/utils/shared";
import { checks, sniff, type Sniffed } from "@/utils/sniff";
import { openProfile } from "@/utils/tabs";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  noTab: $("noTab"), openProfile: $<HTMLButtonElement>("openProfile"), result: $("result"),
  s1: $("s1"), s2: $("s2"), s3: $("s3"),
  drop: $<HTMLButtonElement>("drop"), file: $<HTMLInputElement>("file"), preview: $<HTMLImageElement>("preview"),
  thumbIcon: $("thumbIcon"), dropTitle: $("dropTitle"), dropSub: $("dropSub"), checks: $<HTMLUListElement>("checks"),
  arm: $<HTMLButtonElement>("arm"), waiting: $("waiting"), waitingText: $("waitingText"),
  mime: $<HTMLSelectElement>("mime"),
};

// ---- state -------------------------------------------------------------------
let file: { b64: string; name: string; sniffed: Sniffed; blocked: boolean } | null = null;
let armed = false;
let armedName = "";
let swap: SwapProgress | null = null;
let hasTab = true;
let busy = false;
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
    show("bad", "LinkedIn rejected the upload", `${code(swap.putStatus)}. Use a GIF or PNG under 5 MB, then click Get ready again.`);
  } else if (failed(swap.saveStatus)) {
    show("bad", "LinkedIn couldn't save it", `${code(swap.saveStatus)}. Click Get ready and try again.`);
  } else if (swap.saveStatus != null) {
    show("ok", "Your new photo is live", "It can take a minute to show up everywhere.", { action: ["See my profile", "external", openProfile] });
  } else if (swap.putStatus != null) {
    show("info", "Uploaded", "Click Save on LinkedIn to finish.");
  } else {
    show("info", "Uploading your file…", "Keep the LinkedIn tab open.", { busy: true });
  }
}

function render() {
  const hasFile = !!file;
  const ready = hasFile && !file!.blocked;

  els.noTab.hidden = hasTab;
  const step = (e: HTMLElement, state: "active" | "done" | "later") => { e.className = `card step is-${state}`; };
  step(els.s1, hasFile || armed ? "done" : "active");
  step(els.s2, armed ? "done" : ready ? "active" : "later");
  step(els.s3, armed ? "active" : "later");

  els.waiting.hidden = !armed;
  els.waitingText.textContent = `Waiting for your upload${armedName ? ` of ${armedName}` : ""}…`;
  els.arm.textContent = armed ? "Cancel" : "Get ready";
  els.arm.className = `btn btn-lg btn-block ${armed ? "" : "btn-primary"}`;
  els.arm.disabled = busy || (!armed && (!ready || !hasTab));
  els.arm.title = !armed && !hasTab ? "Open LinkedIn in a tab first" : "";

  renderResult();
}

const showError = (text: string) => { error = text; };

// ---- LinkedIn tab presence ---------------------------------------------------------
async function checkTabs() {
  hasTab = (await browser.tabs.query({ url: LI_MATCH })).length > 0;
  render();
}
browser.tabs.onUpdated.addListener((_id, info) => { if (info.url || info.status === "complete") checkTabs(); });
browser.tabs.onRemoved.addListener(() => checkTabs());

els.openProfile.onclick = () => openProfile();

// ---- shared state from the background (survives the panel closing) -------------------
browser.storage.session.get(["liArmed", "liArmedName", "liSwap"]).then((s) => {
  armed = !!s.liArmed;
  armedName = (s.liArmedName as string) ?? "";
  swap = (s.liSwap as SwapProgress) ?? null;
  render();
});
browser.storage.onChanged.addListener((c, area) => {
  if (area !== "session") return;
  if ("liArmed" in c) armed = !!c.liArmed.newValue;
  if ("liSwap" in c) { swap = (c.liSwap.newValue as SwapProgress) ?? null; error = null; }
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
  render();
  const liPicked: PickedFile = { name: f.name, label: sniffed.label, ok: !file.blocked };
  browser.storage.session.set({ liPicked }).catch(() => {});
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
  if (file) file.blocked = !els.mime.value && checks(file.sniffed, 0, 0, 0).some((c) => c.tone === "bad");
  render();
};

// ---- arm / cancel --------------------------------------------------------------------
els.arm.onclick = async () => {
  busy = true; error = null; render();
  try {
    const cmd = armed ? { __liReconCmd: "disarm" } : { __liReconCmd: "arm", fileB64: file?.b64, ct: effectiveCT() };
    if (!armed && !file) return;
    const r: any = await browser.runtime.sendMessage(cmd);
    if (!r?.ok) return showError(r?.error || "Unknown error.");
    if (!armed) {
      armedName = file!.name;
      await browser.storage.session.set({ liArmedName: armedName });
    }
    // `armed` itself updates via storage.onChanged once the page confirms
  } catch (e: any) {
    showError(e?.message || String(e));
  } finally {
    busy = false; render();
  }
};

checkTabs();

// let the background (and the setup guide) know the panel is open
browser.runtime.connect({ name: PANEL_PORT });

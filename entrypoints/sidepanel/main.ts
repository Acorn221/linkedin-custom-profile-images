// Side panel: arm a live body-swap, then do a normal LinkedIn photo change.
// The main-world hook replaces the upload's body with your file as it fires.
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  s1: $("s1"), s2: $("s2"), s3: $("s3"),
  pick: $<HTMLButtonElement>("pick"), file: $<HTMLInputElement>("file"), filename: $("filename"),
  mime: $<HTMLSelectElement>("mime"), mimehint: $("mimehint"),
  arm: $<HTMLButtonElement>("arm"), status: $("status"),
};

let fileB64: string | null = null;
let fileType = "";
let armed = false;

// The Content-Type we actually send on the swapped PUT: the dropdown override if
// set, else the picked file's own type. Mislabelling is the whole point — it lets
// you fuzz the ingest gate (e.g. animated-WebP bytes declared as image/gif).
const effectiveCT = () => els.mime.value || fileType || "application/octet-stream";

function setStatus(msg: string, tone: "ok" | "muted" | "err" = "ok") {
  els.status.textContent = msg;
  els.status.style.color = tone === "err" ? "#f87171" : tone === "muted" ? "#64748b" : "#22c55e";
}

function render() {
  const hasFile = !!fileB64;
  els.s1.classList.toggle("done", hasFile);
  els.s1.classList.toggle("active", !hasFile);
  els.s2.classList.toggle("done", armed);
  els.s2.classList.toggle("active", hasFile && !armed);
  els.s3.classList.toggle("active", armed);

  els.arm.disabled = !hasFile;
  els.arm.textContent = armed ? "◼ Disarm" : "▶ Arm swap";
  els.arm.classList.toggle("armed", armed);

  if (!hasFile) setStatus("pick your replacement image", "muted");
  else if (!armed) setStatus(`file ready (PUT as ${effectiveCT()}) — click Arm swap`, "ok");
  else setStatus(`ARMED as ${effectiveCT()} — now change your LinkedIn photo (pick → crop → Save)`, "ok");
}

// live armed state from background (survives panel close, and the one-shot auto-disarm)
browser.storage.session.get("liArmed").then(({ liArmed }) => { armed = !!liArmed; render(); });
browser.storage.onChanged.addListener((c, area) => {
  if (area === "session" && "liArmed" in c) { armed = !!c.liArmed.newValue; render(); }
});

// runtime messages are JSON-serialised, so bytes travel as base64.
// Chunked so multi-MB files don't build a giant string one char at a time.
function toBase64(u: Uint8Array) {
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}

// file picker → base64
els.pick.onclick = () => els.file.click();
els.file.onchange = async () => {
  const f = els.file.files?.[0];
  if (!f) return;
  const buf = await f.arrayBuffer();
  fileB64 = toBase64(new Uint8Array(buf));
  fileType = f.type || "application/octet-stream";
  els.filename.textContent = `${f.name} — ${(buf.byteLength / 1024).toFixed(0)} KB — ${fileType}`;
  els.pick.textContent = "Change file…";
  render();
};

// reflect the effective Content-Type as the override changes
const defaultMimeHint = els.mimehint.innerHTML;
els.mime.onchange = () => {
  if (els.mime.value) els.mimehint.textContent = `PUT will declare ${effectiveCT()} regardless of the file's real type.`;
  else els.mimehint.innerHTML = defaultMimeHint;
  render();
};

els.arm.onclick = async () => {
  try {
    if (armed) {
      const r: any = await browser.runtime.sendMessage({ __liReconCmd: "disarm" });
      if (!r?.ok) return setStatus(`failed: ${r?.error || "?"}`, "err");
    } else {
      if (!fileB64) return;
      const r: any = await browser.runtime.sendMessage({ __liReconCmd: "arm", fileB64, ct: effectiveCT() });
      if (!r?.ok) return setStatus(`failed: ${r?.error || "?"} — is a LinkedIn tab open?`, "err");
    }
    // armed flag updates via storage.onChanged
  } catch (e: any) { setStatus(`error: ${e?.message || e}`, "err"); }
};

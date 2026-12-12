// Fake extension APIs so the built side panel renders outside Chrome's extension runtime.
// Query: ?done  ?notab  ?file=<name in /examples/> (a picked file becomes pending)
const q = new URLSearchParams(location.search);
const session = { liPending: null, liSwap: q.has("done") ? { at: 1, putStatus: 201, saveStatus: 200 } : null };
const listeners = [];
const ev = { addListener(f) { listeners.push(f); } };
window.chrome = {
  runtime: {
    id: "x", getURL: (p) => p, connect: () => ({}),
    // mimic the background: setPending → liPending changes
    sendMessage: async (m) => {
      if (m.__liReconCmd === "setPending") {
        session.liPending = m.pending;
        listeners.forEach((f) => f({ liPending: { newValue: m.pending } }, "session"));
      }
      return { ok: true };
    },
  },
  storage: { session: { get: async () => session, set: async () => {} }, onChanged: ev },
  tabs: { query: async () => (q.has("notab") ? [] : [{ id: 1 }]), onUpdated: ev, onRemoved: ev, create() {}, update() {} },
};
if (q.get("file")) addEventListener("load", async () => {
  const name = q.get("file"), blob = await (await fetch("/examples/" + name)).blob();
  const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: blob.type }));
  const inp = document.getElementById("file"); inp.files = dt.files; inp.dispatchEvent(new Event("change"));
});

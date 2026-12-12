// Fake extension APIs so the built side panel renders outside Chrome's extension runtime.
// Query: ?armed  ?done  ?notab  ?file=<name in /examples/>
const q = new URLSearchParams(location.search);
const session = { liArmed: q.has("armed"), liArmedName: "me-waving.gif", liSwap: q.has("done") ? { at: 1, putStatus: 201, saveStatus: 200 } : null };
const ev = { addListener() {} };
window.chrome = {
  runtime: { id: "x", getURL: (p) => p, sendMessage: async () => ({ ok: true }), connect: () => ({}) },
  storage: { session: { get: async () => session, set: async () => {} }, onChanged: ev },
  tabs: { query: async () => (q.has("notab") ? [] : [{ id: 1 }]), onUpdated: ev, onRemoved: ev, create() {}, update() {} },
};
if (q.get("file")) addEventListener("load", async () => {
  const name = q.get("file"), blob = await (await fetch("/examples/" + name)).blob();
  const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: blob.type }));
  const inp = document.getElementById("file"); inp.files = dt.files; inp.dispatchEvent(new Event("change"));
});

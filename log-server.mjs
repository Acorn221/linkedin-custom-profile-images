// Local WebSocket log sink for the LI PFP Recon extension.
//   node log-server.mjs            → listens ws://127.0.0.1:8973 (or $LI_RECON_PORT), writes recon.log
// Each frame is a JSON line {t, kind, line, url}; we write a human-readable line
// to recon.log AND echo to stdout. Read recon.log to see what the browser did.
import { WebSocketServer } from "ws";
import { appendFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PORT = Number(process.env.LI_RECON_PORT) || 8973;
const LOG = join(dirname(fileURLToPath(import.meta.url)), "recon.log");
writeFileSync(LOG, `# li-recon log — started ${new Date().toISOString()}\n`);

const ts = (t) => new Date(t || Date.now()).toISOString().slice(11, 23);
const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });

wss.on("listening", () => console.log(`[log-server] ws://127.0.0.1:${PORT} → ${LOG}`));
wss.on("connection", (sock, req) => {
  const who = req.socket.remoteAddress;
  console.log(`[log-server] client connected (${who})`);
  sock.on("message", (buf) => {
    let rec;
    try { rec = JSON.parse(buf.toString()); } catch { rec = { line: buf.toString() }; }
    const line = `${ts(rec.t)}  ${(rec.kind || "log").padEnd(8)}  ${rec.line ?? ""}`;
    appendFileSync(LOG, line + "\n");
    console.log(line);
  });
  sock.on("close", () => console.log("[log-server] client disconnected"));
});
wss.on("error", (e) => console.error("[log-server] error:", e.message));

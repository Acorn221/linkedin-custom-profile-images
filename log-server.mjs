// Local WebSocket log sink for the LI PFP Recon extension.
//   node log-server.mjs   → listens ws://127.0.0.1:8973 (or $LI_RECON_PORT), writes recon.log
// Also started automatically by `wxt dev` (see wxt.config.ts).
// Each frame is a JSON line {t, kind, line}; we write a human-readable line
// to recon.log AND echo to stdout. Read recon.log to see what the browser did.
import { WebSocketServer } from "ws";
import { appendFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const PORT = Number(process.env.LI_RECON_PORT) || 8973;
const LOG = join(dirname(fileURLToPath(import.meta.url)), "recon.log");
const ts = (t) => new Date(t || Date.now()).toISOString().slice(11, 23);

/** Start the sink. Resolves to the server, or null if the port is already taken. */
export function startLogServer() {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });
    wss.on("listening", () => {
      writeFileSync(LOG, `# li-recon log — started ${new Date().toISOString()}\n`);
      console.log(`[log-server] ws://127.0.0.1:${PORT} → ${LOG}`);
      resolve(wss);
    });
    wss.on("error", (e) => {
      if (e.code === "EADDRINUSE") {
        console.log(`[log-server] :${PORT} already in use — assuming a sink is already running`);
        resolve(null);
      } else console.error("[log-server] error:", e.message);
    });
    wss.on("connection", (sock, req) => {
      console.log(`[log-server] client connected (${req.socket.remoteAddress})`);
      sock.on("message", (buf) => {
        let rec;
        try { rec = JSON.parse(buf.toString()); } catch { rec = { line: buf.toString() }; }
        const line = `${ts(rec.t)}  ${(rec.kind || "log").padEnd(8)}  ${rec.line ?? ""}`;
        appendFileSync(LOG, line + "\n");
        console.log(line);
      });
      sock.on("close", () => console.log("[log-server] client disconnected"));
    });
  });
}

// run directly: `node log-server.mjs` / `pnpm logs`
if (process.argv[1] === fileURLToPath(import.meta.url)) startLogServer();

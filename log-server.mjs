// Local WebSocket log sink for the Animated Avatar dev build.
//   node log-server.mjs   → listens ws://127.0.0.1:8973 (or $LI_RECON_PORT), writes recon.log
// Also started automatically by `wxt dev` (see wxt.config.ts).
// Each frame is a JSON line {t, kind, line}; we write a human-readable line
// to recon.log AND echo to stdout. The file is chmod 0600 because captured
// requests can contain CSRF tokens and signed upload URLs; .gitignore excludes
// it for the same reason.
import { WebSocketServer } from "ws";
import { appendFileSync, chmodSync, renameSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const PORT = Number(process.env.LI_RECON_PORT) || 8973;
const MAX_BYTES = Number(process.env.LI_RECON_MAX_BYTES) || 10 * 1024 * 1024;
const LOG = join(dirname(fileURLToPath(import.meta.url)), "recon.log");

const ts = (t) => new Date(t || Date.now()).toISOString().slice(11, 23);

// Keep one line per record and strip control characters so a malicious page
// cannot forge log entries or ANSI-escape the terminal.
const clean = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r?\n/g, "\\n")
    .slice(0, 4000);

function rotateIfNeeded() {
  try {
    if (statSync(LOG).size < MAX_BYTES) return;
    renameSync(LOG, `${LOG}.1`); // overwrite the previous rotation
    writeFileSync(LOG, `# li-recon log — rotated ${new Date().toISOString()}\n`, { mode: 0o600 });
    console.log(`[log-server] rotated at ${MAX_BYTES} bytes → recon.log.1`);
  } catch (e) {
    console.error("[log-server] rotate failed:", e.message);
  }
}

/** Start the sink. Resolves to the server, or null if the port is already taken. */
export function startLogServer() {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });
    let clients = 0;

    wss.on("listening", () => {
      writeFileSync(LOG, `# li-recon log — started ${new Date().toISOString()}\n`, { mode: 0o600 });
      try {
        chmodSync(LOG, 0o600);
      } catch {
        /* non-POSIX filesystem */
      }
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
      clients++;
      const who = req.socket.remoteAddress;
      console.log(`[log-server] client connected (${who}); ${clients} open`);
      sock.on("message", (buf) => {
        let rec;
        try {
          rec = JSON.parse(buf.toString());
        } catch {
          rec = { line: buf.toString() };
        }
        // Keepalives exist only to keep the MV3 service worker alive.
        if (rec.kind === "keepalive" || rec.kind === "ping") return;

        const line = `${ts(rec.t)}  ${String(rec.kind || "log").padEnd(8)}  ${clean(rec.line)}`;
        try {
          rotateIfNeeded();
          appendFileSync(LOG, line + "\n");
        } catch (e) {
          console.error("[log-server] write failed:", e.message);
        }
        console.log(line);
      });
      sock.on("close", () => {
        clients--;
        console.log(`[log-server] client disconnected; ${clients} open`);
      });
      sock.on("error", (e) => console.error("[log-server] client error:", e.message));
    });
  });
}

// run directly: `node log-server.mjs` / `pnpm logs`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await startLogServer();
  if (server) {
    const shutdown = () => {
      console.log("\n[log-server] shutting down");
      try {
        server.close(() => process.exit(0));
        // Don't hang forever on a stuck socket.
        setTimeout(() => process.exit(0), 500).unref();
      } catch {
        process.exit(0);
      }
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }
}

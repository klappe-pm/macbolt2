import path from "node:path";
import { execFile } from "node:child_process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const host = process.env.TAURI_DEV_HOST;

/** True for a connection from this Mac itself. */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const v4 = address.startsWith("::ffff:") ? address.slice(7) : address;
  return v4 === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * Development only: lets the page in a plain browser reach the same Rust commands the app uses,
 * by running `boltctl`. Never part of the built app. Answers only connections from this Mac.
 */
function boltBridge(): Plugin {
  const bin = path.resolve(import.meta.dirname, "target/debug/boltctl");
  return {
    name: "bolt-dev-bridge",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__bolt/call", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          return res.end();
        }
        // Another website can post plain text here without asking, but not JSON.
        if (!req.headers["content-type"]?.startsWith("application/json")) {
          res.statusCode = 415;
          return res.end();
        }
        // Only this Mac: with TAURI_DEV_HOST the server listens on the network, and a client that is not
        // a browser sends neither header checked below.
        if (!isLoopback(req.socket.remoteAddress)) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ error: "only this Mac may call this" }));
        }
        // Only the page itself: a request from another site or a cross-site fetch is refused.
        const site = req.headers["sec-fetch-site"];
        const origin = req.headers.origin;
        const sameOrigin = (!site || site === "same-origin" || site === "none") && (!origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin));
        if (!sameOrigin) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ error: "only the MacBolt page may call this" }));
        }
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          let cmd = "";
          let args = "{}";
          try {
            const parsed = JSON.parse(body);
            cmd = String(parsed.cmd);
            args = JSON.stringify(parsed.args ?? {});
          } catch {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "bad request" }));
          }
          const child = execFile(
            bin,
            [cmd, "-"],
            { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, BOLT_DRY_RUN: "1" } },
            (err, stdout, stderr) => {
              res.setHeader("content-type", "application/json");
              if (err) {
                res.statusCode = 500;
                return res.end(JSON.stringify({ error: (stderr || err.message).trim() }));
              }
              res.end(stdout);
            },
          );
          child.stdin?.end(args);
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), boltBridge()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/target/**", "**/crates/**"] },
  },
  build: { target: "safari16", chunkSizeWarningLimit: 1500 },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
} as never);

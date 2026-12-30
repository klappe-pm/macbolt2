// Takes a picture of each named screen from the development server, in light and dark, with Chrome.
//   node app/scripts/screens/shoot.mjs <folder> today projects 'projects/…'
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [out, ...screens] = process.argv.slice(2);
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [width, height] = (process.env.SIZE ?? "1280x820").split("x").map(Number);
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(path.join(tmpdir(), "macbolt-shots-"));
const browser = spawn(chrome, ["--headless=new", "--no-sandbox", "--use-mock-keychain", "--password-store=basic", "--disable-gpu", "--no-default-browser-check", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let page;
for (let i = 0; i < 60 && !page; i++) {
  await sleep(500);
  page = await fetch("http://127.0.0.1:9333/json").then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => undefined);
}
if (!page) throw new Error("Chrome did not start");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  waiting.get(d.id)?.(d.result);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const late = setTimeout(() => reject(new Error(`Chrome did not answer ${method}`)), 20000);
  waiting.set(++id, (r) => (clearTimeout(late), resolve(r)));
  ws.send(JSON.stringify({ id, method, params }));
});

await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
for (const theme of ["light", "dark"]) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  for (const screen of screens) {
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: screen.startsWith("http") ? screen : `http://localhost:1420/#/${screen}` });
    await sleep(Number(process.env.WAIT ?? 6000));
    const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !!process.env.FULL, ...(process.env.FULL ? { clip: { x: 0, y: 0, width, height: (await send("Page.getLayoutMetrics")).cssContentSize.height, scale: 0.5 } } : {}) });
    const file = path.join(out, `${screen.replace(/[^a-z0-9]+/gi, "-")}-${theme}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(file);
  }
}
ws.close();
browser.kill();
process.exit(0);

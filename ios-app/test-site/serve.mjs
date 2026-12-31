// Runs the built website on https://localhost:3443 for the app's tests: no mail, SMS, M-Pesa or other real
// service, whatever .env files are on this computer. The tests also use it to lose the connection, send a
// notification to the simulator and answer Face ID (see /__test/ below).
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv, promisify } from "node:util";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import mysql from "mysql2/promise";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..", "..");
const certificates = resolve(process.env.TEST_CERTIFICATES || join(root, "ios-app", "build", "certificates"));
const pictures = join(root, "ios-app", "build", "screenshots");
const PORT = 3443, SITE_PORT = 3444, origin = `https://localhost:${PORT}`;
const database = process.env.TEST_DATABASE_URL || "mysql://root@127.0.0.1:3306/healthfield_ios_test";
const app = "ke.co.healthfieldpharmacy.app";

const env = {};
for (const name of ["PATH", "Path", "HOME", "SystemRoot", "TEMP", "TMP", "TMPDIR", "USERPROFILE"]) if (process.env[name]) env[name] = process.env[name];
// A name that is set, even to nothing, is not read from the file again.
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  const path = join(root, file);
  if (existsSync(path)) for (const name of Object.keys(parseEnv(readFileSync(path, "utf8")))) env[name] = "";
}
Object.assign(env, {
  NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(SITE_PORT), APP_URL: origin, API_PUBLIC_URL: origin, CORS_ALLOWED_ORIGINS: origin,
  DATABASE_URL: database, RUN_MIGRATIONS: "false", BACKGROUND_JOBS: "false", STORAGE_ROOT: mkdtempSync(join(tmpdir(), "healthfield-test-")),
  AUTH_SECRET: randomBytes(32).toString("hex"), API_SHARED_SECRET: randomBytes(32).toString("hex"),
  // A key made here, which Apple does not know: enough to switch notifications on, and to save a phone.
  APPLE_TEAM_ID: "TEST000000", APNS_KEY_ID: "TEST000000",
  APNS_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64").replace(/^/, "-----BEGIN PRIVATE KEY-----\\n").concat("\\n-----END PRIVATE KEY-----"),
});
const site = spawn(process.execPath, ["server.cjs"], { cwd: root, env, stdio: "inherit" });
site.on("exit", (code) => { console.error(`The website stopped (${code}).`); process.exit(1); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { site.kill(); process.exit(0); });

const db = mysql.createPool({ uri: database, connectionLimit: 2 });
let mode = "up";

const face = (event) => run("xcrun", ["simctl", "spawn", "booted", "notifyutil", ...event]);
const controls = {
  async mode({ value }) { mode = ["down", "busy"].includes(value) ? value : "up"; return mode; },
  async devices() { return (await db.query("SELECT endpoint FROM push_devices"))[0].map((row) => new URL(row.endpoint).host).join(); },
  async order({ number }) { return (await db.query("SELECT status FROM orders WHERE order_number = ?", [number]))[0][0]?.status; },
  async screenshot({ name }, picture) {
    if (!/^[\w-]+$/.test(name)) throw new Error("A plain name is needed.");
    mkdirSync(pictures, { recursive: true });
    writeFileSync(join(pictures, `${name}.png`), picture);
  },
  async enrol({ value }) {
    await face(["-s", "com.apple.BiometricKit.enrollmentChanged", value === "0" ? "0" : "1"]);
    await face(["-p", "com.apple.BiometricKit.enrollmentChanged"]);
  },
  async face({ value }) { await face(["-p", `com.apple.BiometricKit_Sim.pearl.${value === "0" ? "nomatch" : "match"}`]); },
  async push({ path }) {
    const note = JSON.stringify({ aps: { alert: { title: "Out for delivery", body: "HF-TEST-2 is on its way to you." }, sound: "default" }, path });
    // On a busy Mac this command sometimes never ends.
    for (let left = 3; ; left--) {
      const sent = run("xcrun", ["simctl", "push", "booted", app, "-"], { timeout: 25_000, killSignal: "SIGKILL" });
      sent.child.stdin.on("error", () => {});
      sent.child.stdin.end(note);
      try { return void await sent; } catch (error) {
        console.error("Sending the notification failed:", error.killed ? "no answer in 25 seconds" : error.message);
        if (left === 1) throw error;
      }
    }
  },
};

createServer({ key: readFileSync(join(certificates, "site.key")), cert: readFileSync(join(certificates, "site.pem")) }, async (incoming, outgoing) => {
  const url = new URL(incoming.url, origin);
  const control = url.pathname.match(/^\/__test\/(\w+)$/)?.[1];
  if (control) {
    try {
      const body = [];
      for await (const part of incoming) body.push(part);
      const answer = Object.hasOwn(controls, control) ? await controls[control](Object.fromEntries(url.searchParams), Buffer.concat(body)) : undefined;
      outgoing.end(String(answer ?? "done"));
    } catch (error) {
      console.error(`Test control ${control} failed:`, error.message);
      outgoing.writeHead(500).end(error.message);
    }
    return;
  }
  if (mode === "down") return incoming.socket.destroy();
  if (mode === "busy") return outgoing.writeHead(503, { "Content-Type": "text/plain" }).end("Restarting");
  const headers = { ...incoming.headers, "x-forwarded-host": `localhost:${PORT}`, "x-forwarded-proto": "https", "x-forwarded-for": "127.0.0.1" };
  const passed = request({ host: "127.0.0.1", port: SITE_PORT, method: incoming.method, path: incoming.url, headers }, (answer) => {
    outgoing.writeHead(answer.statusCode, answer.headers);
    answer.pipe(outgoing);
  });
  passed.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(passed);
}).listen(PORT, "127.0.0.1", () => console.log(`Test site: ${origin}`));

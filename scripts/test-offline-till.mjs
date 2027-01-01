// Tests the till without internet, end to end: the built website, a made-up shop in a throwaway database,
// and a real Chrome whose connection is cut, restored and dropped half-way. Nothing real is touched: every
// setting from the .env files is blanked, so no mail, SMS or M-Pesa request can leave this computer.
//
//   npm run build && npm run build:api && npm run test:offline-till
//
// With --office it checks the sales office instead (scripts/sales-office-checks.mjs), beside this one if wanted:
// the two use their own database and ports.
//
// Needs MySQL on this computer and Chrome (or CHROME_PATH). SCREENSHOTS=<folder> keeps pictures.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import mysql from "mysql2/promise";
import { officeChecks } from "./sales-office-checks.mjs";

const root = resolve(import.meta.dirname, "..");
const OFFICE = process.argv.includes("--office");
const PORT = OFFICE ? 3467 : 3457, SITE_PORT = PORT + 1, origin = `http://localhost:${PORT}`;
const url = new URL(process.env.TEST_DATABASE_URL || `mysql://root@127.0.0.1:3306/healthfield_offline_test${OFFICE ? "_office" : ""}`);
const name = url.pathname.slice(1);
// It is emptied first and removed at the end, so it can never be pointed at a real database by mistake.
if (!/^healthfield_offline_test\w*$/.test(name) || !["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("Only a healthfield_offline_test database on this computer may be used.");
const chromePath = process.env.CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(existsSync);
const work = mkdtempSync(join(tmpdir(), "healthfield-till-"));
const pictures = process.env.SCREENSHOTS;
if (pictures) mkdirSync(pictures, { recursive: true });
const PASSWORD = "test-only-till-1";

/* ---- A made-up shop ---- */
const server = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: url.username, password: decodeURIComponent(url.password) });
await server.query(`DROP DATABASE IF EXISTS \`${name}\``);
await server.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
const db = mysql.createPool({ uri: url.href, connectionLimit: 3 });
const q = async (sql, values) => (await db.query(sql, values))[0];
const one = async (sql, values) => (await q(sql, values))[0];
let site, chrome, proxy, log = "";

const env = {};
for (const key of ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"]) if (process.env[key]) env[key] = process.env[key];
// A name that is set, even to nothing, is not read from the file again.
for (const file of [".env", ".env.local", ".env.production", ".env.production.local", "api-service/.env"]) {
  const path = join(root, file);
  if (existsSync(path)) for (const key of Object.keys(parseEnv(readFileSync(path, "utf8")))) env[key] = "";
}
Object.assign(env, {
  NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(SITE_PORT), APP_URL: origin, API_PUBLIC_URL: origin, CORS_ALLOWED_ORIGINS: origin,
  DATABASE_URL: url.href, RUN_MIGRATIONS: "false", BACKGROUND_JOBS: "false", STORAGE_ROOT: join(work, "storage"),
  AUTH_SECRET: randomBytes(32).toString("hex"), API_SHARED_SECRET: randomBytes(32).toString("hex"),
});

/* ---- The connection between the till and the website ---- */
let mode = "up"; // up | down | drop (the server gets a sale, its answer never arrives) | wifi (a hotspot's login page)
let newVersion = "";
let dropped = 0;
proxy = createServer((incoming, outgoing) => {
  if (mode === "down") return incoming.socket.destroy();
  if (mode === "wifi") return outgoing.writeHead(200, { "Content-Type": "text/html" }).end("<h1>Welcome to the hotspot. Please log in.</h1>");
  const headers = { ...incoming.headers, "x-forwarded-host": `localhost:${PORT}`, "x-forwarded-proto": "http" };
  delete headers["accept-encoding"];
  const passed = request({ host: "127.0.0.1", port: SITE_PORT, method: incoming.method, path: incoming.url, headers }, (answer) => {
    const parts = [];
    answer.on("data", (part) => parts.push(part));
    answer.on("end", () => {
      if (mode === "drop" && incoming.method === "POST" && /offline-sales|walk-in-sales/.test(incoming.url)) { dropped += 1; return incoming.socket.destroy(); }
      let body = Buffer.concat(parts);
      if (newVersion && incoming.url === "/pos") {
        const version = body.toString().match(/data-till-version="([^"]+)"/)[1];
        body = Buffer.from(body.toString().replaceAll(version, newVersion));
      }
      const kept = { ...answer.headers, "content-length": body.length };
      delete kept["transfer-encoding"];
      outgoing.writeHead(answer.statusCode, kept);
      outgoing.end(body);
    });
  });
  passed.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(passed);
}).listen(PORT, "127.0.0.1");

/* ---- Chrome, driven through its own debugging connection ---- */
let socket, sessionId, calls, nextCall = 0, dialogs = [], cookies = [];
async function openChrome(start = "about:blank") {
  const profile = join(work, "profile");
  rmSync(join(profile, "DevToolsActivePort"), { force: true });
  chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--window-size=1440,900", start], { stdio: "ignore" });
  const file = join(profile, "DevToolsActivePort");
  for (let left = 100; !existsSync(file) || !readFileSync(file, "utf8").includes("\n"); left--) { if (!left) throw new Error("Chrome did not start."); await sleep(100); }
  const [port, path] = readFileSync(file, "utf8").trim().split("\n");
  socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  calls = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const call = calls.get(message.id); calls.delete(message.id); return message.error ? call?.fail(new Error(message.error.message)) : call?.done(message.result); }
    if (message.method === "Page.javascriptDialogOpening") { dialogs.push(message.params.message); void send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {}); }
  };
  const { targetInfos } = await send("Target.getTargets", {}, null);
  ({ sessionId } = await send("Target.attachToTarget", { targetId: targetInfos.find(({ type }) => type === "page").targetId, flatten: true }, null));
  for (const domain of ["Page", "Runtime"]) await send(`${domain}.enable`);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (cookies.length) await send("Storage.setCookies", { cookies }, null);
}
function send(method, params = {}, session = sessionId) {
  return new Promise((done, fail) => { const id = ++nextCall; calls.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })); });
}
/** As when the power goes: nothing gets the chance to save. */
async function killChrome() {
  // Chrome writes cookies down every half minute; a real sign-in is older than that, so it is carried over.
  if (socket?.readyState === 1) ({ cookies } = await send("Storage.getCookies", {}, null));
  const gone = new Promise((done) => chrome.once("exit", done));
  if (process.platform === "win32") spawnSync("taskkill", ["/F", "/T", "/PID", String(chrome.pid)], { stdio: "ignore" }); else chrome.kill("SIGKILL");
  await gone; chrome = null; await sleep(500);
}
async function page(work, ...values) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${work})(...${JSON.stringify(values)})`, awaitPromise: true, returnByValue: true, userGesture: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}
async function until(what, check, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
    if (Date.now() > end) { await picture("failed"); throw new Error(`Waited ${seconds}s for: ${what}\n--- the website said ---\n${log.slice(-3000)}\n--- on the screen ---\n${await text().catch(() => "?")}`); }
    await sleep(100);
  }
}
const text = () => page(() => document.body.innerText);
const sees = (words, seconds) => until(`"${words}" on the screen`, async () => (await text()).toLowerCase().includes(words.toLowerCase()), seconds);
const goto = async (path) => { await send("Page.navigate", { url: origin + path }); };
const picture = async (title) => { if (pictures) writeFileSync(join(pictures, `${title}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
/** Presses the enabled button (or link) with exactly these words, or this label. */
const press = (words, inside = "body") => until(`a button "${words}"`, () => page((words, inside) => {
  const scope = [...document.querySelectorAll(inside)].at(-1);
  const found = [...(scope?.querySelectorAll("button,a,summary") ?? [])].find((item) => !item.disabled && Object.keys(item).some((key) => key.startsWith("__reactProps")) && [item.innerText.trim(), item.getAttribute("aria-label")].includes(words));
  found?.click(); return Boolean(found);
}, words, inside));
const type = (selector, value) => until(`the field ${selector}`, () => page((selector, value) => {
  const field = [...document.querySelectorAll(selector)].at(-1);
  // Drawn by the server first; typing counts only once the page has come alive.
  if (!field || !Object.keys(field).some((key) => key.startsWith("__reactProps"))) return false;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}, selector, value));
const add = (product) => until(`the product ${product}`, () => page((product) => {
  const tile = [...document.querySelectorAll('[aria-label="Products"] button')].find((item) => !item.disabled && item.querySelector("strong")?.innerText === product);
  tile?.click(); return Boolean(tile);
}, product));
const left = (product) => page((product) => [...document.querySelectorAll('[aria-label="Products"] button')].find((item) => item.querySelector("strong")?.innerText === product)?.innerText.match(/(\d+) left/)?.[1], product).then(Number);
const kept = () => page(() => new Promise((done, fail) => {
  const open = indexedDB.open("healthfield-till");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => { const all = open.result.transaction("sales").objectStore("sales").getAll(); all.onsuccess = () => { open.result.close(); done(all.result.sort((a, b) => a.seq - b.seq)); }; };
}));
const unsent = async () => (await kept()).filter((entry) => entry.status !== "SENT").length;
const back = async () => { mode = "up"; await page(() => { window.dispatchEvent(new Event("online")); }); };
const cut = async () => { mode = "down"; await page(() => { window.dispatchEvent(new Event("offline")); }); await sees("You can keep selling"); };
async function signIn(email) {
  await goto("/login"); await until("the sign-in page", () => page(() => location.pathname === "/login" && document.readyState === "complete"));
  const status = await page(async (email, password) => (await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })).status, email, PASSWORD);
  assert.equal(status, 200, "signing in");
}
async function sell(products, { code, prescription, customer } = {}) {
  for (const product of products) await add(product);
  await press("Pay Now");
  if (code) await press("M-PESA code", "form"); else await press("Cash", "form");
  if (customer) { await type('[class*="sheetBody"]>[class*="sheetFields"] label:first-child input', customer[0]); await type('form[class*="sheet"] input[type="tel"]', customer[1]); }
  if (code) await type('input[placeholder^="e.g. TLV"]', code); else await press("Exact");
  if (prescription) await page(() => document.querySelector('input[type="checkbox"]').click());
  await press("Complete sale");
}
const orders = async () => (await one("SELECT COUNT(*) AS n FROM orders")).n;
const stock = async (id) => one("SELECT quantity_available AS available, quantity_reserved AS reserved FROM branch_inventory WHERE branch_id = 1 AND product_id = ?", [id]);
let passed = 0;
async function check(title, work) { const began = Date.now(); await work(); passed += 1; console.log(`ok ${passed} - ${title} (${((Date.now() - began) / 1000).toFixed(1)}s)`); }

try {
  await migrate(drizzle(db), { migrationsFolder: join(root, "drizzle") });
  execFileSync(process.execPath, [join(root, "scripts", "seed-admin.mjs")], { cwd: root, env: { ...env, DATABASE_URL: url.href }, stdio: "ignore" });
  await q("DELETE FROM pos_tills"); await q("DELETE FROM branches");
  await q("INSERT INTO branches (id, name, code, phone, address, is_active) VALUES (1, 'Test shop', 'TST', '0700000000', 'Test street', 1)");
  await q("INSERT INTO pos_tills (id, branch_id, code, name, is_active) VALUES (1, 1, 'TST-1', 'Till 1', 1), (2, 1, 'TST-2', 'Till 2', 1)");
  await q("UPDATE site_settings SET mpesa_till_number = '000000', mpesa_account_name = 'TEST ONLY', pos_cash_enabled = 1, pos_mpesa_enabled = 1, pos_manual_enabled = 1");
  await q("INSERT INTO branch_inventory (branch_id, product_id, quantity_available) SELECT 1, id, 20 FROM products");
  await q("UPDATE products SET prescription_required = 1 WHERE name = 'Dettol Antiseptic Liquid'");
  const hash = await bcrypt.hash(PASSWORD, 4);
  const person = async (email, role, first) => (await q("INSERT INTO users (email, password_hash, role, first_name, last_name, home_branch_id, is_active, email_verified_at) VALUES (?, ?, ?, ?, 'Tester', 1, 1, NOW())", [email, hash, role, first])).insertId;
  const amina = await person("amina@example.test", "STAFF", "Amina");
  const brian = await person("brian@example.test", "STAFF", "Brian");
  await person("owner@example.test", "ADMIN", "Olive");
  for (const id of [amina, brian]) for (const permission of ["POS_USE", "RECEIPTS_VIEW"]) await q("INSERT INTO staff_permissions (user_id, permission) VALUES (?, ?)", [id, permission]);
  const product = Object.fromEntries((await q("SELECT id, name FROM products")).map((row) => [row.name, row.id]));
  const PANADOL = "Panadol Extra Tablets", VITAMIN = "Vitamin C 1000mg", DETTOL = "Dettol Antiseptic Liquid", NIVEA = "Nivea Natural Glow";

  site = spawn(process.execPath, ["server.cjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [site.stdout, site.stderr]) stream.on("data", (part) => { log += part; });
  await Promise.all([openChrome(), until("the website", async () => { if (site.exitCode !== null) throw new Error(log); return (await fetch(`http://127.0.0.1:${SITE_PORT}/api/pos/ping`)).ok; }, 60)]);

  if (OFFICE) await officeChecks({ q, one, page, press, type, sees, until, goto, signIn, sell, check, picture, stock, product, people: { amina, brian } });
  else {
    let session;
    await check("online: opening a session and a cash sale work as before", async () => {
      await signIn("amina@example.test");
      await goto("/staff/sales"); await sees("Open your cashier session");
      await type('form label:nth-of-type(3) input', "100"); await type('form label:nth-of-type(4) input', "1000");
      await press("Open session"); await sees("Start a new sale");
      session = await one("SELECT * FROM pos_sessions WHERE status = 'OPEN'");
      await sell([PANADOL, PANADOL]); await sees("Sale complete"); await picture("online-complete");
      const order = await one("SELECT * FROM orders");
      assert.equal(order.payment_status, "PAID"); assert.equal(Number(order.total), 240);
      await press("Print receipt");
      await until("the receipt in the printing frame", () => page((number) => document.querySelector('iframe[title="Receipt printing"]')?.contentDocument?.querySelector(".thermal-receipt")?.innerText.includes(number), order.order_number));
      await press("New sale"); await until("fresh stock", async () => await left(PANADOL) === 18);
      await until("the till saved on this computer", () => page(async () => Boolean(await (await caches.open("healthfield-till")).match("/pos"))), 40);
      await add(PANADOL); await add(NIVEA); await add(VITAMIN); await sleep(300); await picture("online-till");
      if (pictures) for (const [title, width, height] of [["tablet", 1024, 768], ["phone", 390, 800]]) { await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(300); await picture(title); }
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await press("Clear"); await sees("Start a new sale");
    });

    await check("offline: a cash sale is kept on the computer, stock goes down, nothing reaches the server", async () => {
      await cut();
      await sell([PANADOL]); await sees("Sale saved"); await picture("offline-saved"); await press("New sale");
      assert.equal(await unsent(), 1); assert.equal(await orders(), 1); assert.equal(await left(PANADOL), 17);
      await sees("1 sale waiting to be sent");
    });

    await check("the browser is killed with a sale waiting; the till opens again without internet and sells on", async () => {
      await killChrome(); await openChrome();
      await goto("/staff/sales"); await sees("Continue this cashier session?"); await press("Continue session");
      assert.equal(await page(() => location.pathname), "/pos");
      assert.equal(await unsent(), 1); assert.equal(await left(PANADOL), 17);
      // Prescription-only: refused until the cashier confirms.
      await sell([DETTOL]); await sees("Confirm that you have seen the prescription");
      await page(() => document.querySelector('input[type="checkbox"]').click()); await press("Complete sale"); await sees("Sale saved"); await press("New sale");
      // Codes typed by hand: one Safaricom will know, one mistyped.
      await sell([VITAMIN], { code: "TLV4K7M2QX" }); await sees("not yet verified"); await picture("offline-mpesa");
      // The till prints this receipt itself. The print window is held back so that the paper can be looked at.
      await page(() => { window.print = () => {}; }); await press("Print receipt");
      const paper = await until("the receipt", () => page(() => document.querySelector(".offline-receipt")?.textContent));
      for (const words of ["OFF-TST1-", "TLV4K7M2QX", "NOT YET VERIFIED", "ORDER TOTAL", "950.00", "Made without internet"]) assert.ok(paper.includes(words), `the receipt says "${words}"`);
      assert.ok(!paper.includes("TOTAL PAID"));
      // Having the words is not enough: in print nothing may lie over them, or the paper comes out white.
      await send("Emulation.setEmulatedMedia", { media: "print" }); await sleep(300);
      const onTop = await page(() => { const box = document.querySelector(".offline-receipt .thermal-receipt").getBoundingClientRect(); return document.elementFromPoint(box.left + box.width / 2, box.top + 60)?.closest(".offline-receipt") !== null; });
      if (pictures) { await picture("offline-receipt"); writeFileSync(join(pictures, "offline-receipt.pdf"), Buffer.from((await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true })).data, "base64")); }
      await send("Emulation.setEmulatedMedia", { media: "" });
      assert.equal(onTop, true, "the printed receipt is not covered by the page");
      await press("New sale");
      await sell([VITAMIN], { code: "TLV4K7M2QA" }); await sees("Sale saved"); await press("New sale");
      await add(NIVEA); await press("Pay Now"); await picture("offline-pay"); await press("Close", "form"); await press("Clear");
      assert.equal(await unsent(), 4); assert.equal(await orders(), 1);
    });

    await check("a hotspot's login page does not count as sent", async () => {
      mode = "wifi"; await page(() => { window.dispatchEvent(new Event("online")); }); await sleep(1500);
      assert.equal(await unsent(), 4); await sees("No internet");
    });

    await check("the connection drops while sending: the server has the sale, the till tries again, it is recorded once", async () => {
      // Meanwhile another till sold the last Panadol, a price changed, and Safaricom reported two payments.
      await q("UPDATE branch_inventory SET quantity_available = 0 WHERE product_id = ?", [product[PANADOL]]);
      await q("UPDATE products SET price = 400 WHERE id = ?", [product[DETTOL]]);
      await q("INSERT INTO mpesa_incoming_payments (receipt_number, amount, payer_name) VALUES ('TLV4K7M2QX', 950, 'A Customer'), ('TLV4K7M2QB', 950, 'B Customer')");
      mode = "drop"; const before = dropped; await page(() => { window.dispatchEvent(new Event("online")); });
      await until("the server to have the first sale", async () => await orders() === 2);
      await until("the lost answer", () => dropped > before); await sleep(300);
      assert.equal(await unsent(), 4, "an unanswered sale stays on the till");
      // Even a cut like that followed by the browser closing.
      await killChrome(); await openChrome(); mode = "down"; await goto("/pos"); await sees("Continue this cashier session?"); assert.equal(await unsent(), 4);
      mode = "up"; await signIn("amina@example.test"); await goto("/staff");
      await until("all sales sent from behind the back office", async () => await unsent() === 0);
      assert.equal(await orders(), 5);
      const rows = await q("SELECT o.*, unix_timestamp(o.transacted_at) AS sold FROM orders o ORDER BY id");
      assert.deepEqual(rows.map((row) => Number(row.total)), [240, 120, 350, 950, 950], "in the order they were made, at the prices charged");
      const till = await kept();
      till.forEach((entry, index) => assert.ok(Math.abs(Date.parse(entry.sale.soldAt) / 1000 - rows[index + 1].sold) < 2, "recorded with the time of the sale"));
      assert.deepEqual(rows.map((row) => row.payment_status), ["PAID", "PAID", "PAID", "PAID", "PENDING"], "only the code Safaricom knows is confirmed");
      assert.deepEqual(await stock(product[PANADOL]), { available: 0, reserved: 0 });
      assert.deepEqual(await stock(product[VITAMIN]), { available: 19, reserved: 1 }, "unverified goods stay reserved");
      assert.match(till[1].notes.join(), /shelf price is now KES 400/);
      assert.equal(till[3].paid, false);
      assert.ok(!JSON.stringify(till).includes("customerName"));
      assert.equal((await one("SELECT COUNT(*) AS n FROM payment_transactions WHERE receipt_number = ?", [`CASH-${till[0].sale.receiptNumber}`])).n, 1, "the number on the customer's paper can be found");
    });

    await check("a mistyped code can be corrected and is then confirmed", async () => {
      await goto("/pos"); await sees("Continue this cashier session?"); await press("Continue session"); await sees("Start a new sale");
      await press("Offline sales"); await sees("Sent, please check"); await picture("sales-on-this-computer");
      await type('input[aria-label="Correct M-PESA code"]', "TLV4K7M2QX"); await press("Save code"); await sees("already on another sale");
      await type('input[aria-label="Correct M-PESA code"]', "TLV4K7M2QB"); await press("Save code");
      await until("the payment confirmed", async () => (await kept())[3].paid === true);
      assert.equal((await one("SELECT COUNT(*) AS n FROM orders WHERE payment_status <> 'PAID'")).n, 0);
      assert.deepEqual(await stock(product[VITAMIN]), { available: 18, reserved: 0 });
      await press("Close", '[aria-label="Sales on this computer"]');
    });

    await check("the same sale arriving five times at once is recorded once", async () => {
      const before = await orders();
      const sale = { ...(await kept())[0].sale, id: randomUUID(), items: [{ productId: product[NIVEA], name: NIVEA, quantity: 1, unitPrice: 650, shelfPrice: 650 }], payments: [{ method: "CASH", amount: 650, cashReceived: 1000 }], total: 650 };
      const answers = await page((sale) => Promise.all(Array.from({ length: 5 }, async () => { const answer = await fetch("/api/pos/offline-sales", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sale) }); return [answer.ok, (await answer.json()).id]; })), sale);
      assert.ok(answers.every(([ok]) => ok), JSON.stringify(answers)); assert.equal(new Set(answers.map(([, id]) => id)).size, 1);
      assert.equal(await orders(), before + 1); assert.equal((await stock(product[NIVEA])).available, 19);
    });

    await check("an online sale whose answer is lost is kept and sent again under the same ID", async () => {
      const before = await orders();
      mode = "drop"; await sell([NIVEA]); await sees("Sale saved"); await press("New sale");
      assert.equal(await orders(), before + 1, "the server had it already"); assert.equal(await unsent(), 1);
      await back(); await until("the sale sent", async () => await unsent() === 0);
      assert.equal(await orders(), before + 1); assert.equal((await stock(product[NIVEA])).available, 18);
    });

    await check("a sign-in that ended does not lose the sale; it goes after signing in again", async () => {
      const before = await orders();
      await q("UPDATE auth_sessions SET revoked_at = NOW()");
      await sell([NIVEA]); await sees("Sale saved"); await press("New sale"); await sees("Your sign-in has ended");
      assert.equal(await orders(), before); assert.equal(await unsent(), 1);
      await signIn("amina@example.test"); await goto("/pos"); await until("the sale sent", async () => await unsent() === 0);
      assert.equal(await orders(), before + 1);
    });

    await check("a session closed elsewhere still gets its sale, and its expected cash is put right", async () => {
      await sees("Continue this cashier session?"); await press("Continue session"); await cut();
      await sell([NIVEA]); await sees("Sale saved"); await press("New sale");
      await press("Close session"); await sees("Close the session after it has been sent"); await press("Close", "section");
      await q("UPDATE pos_sessions SET status = 'CLOSED', expected_cash = 5000, actual_cash = 5650, cash_difference = 650, closed_at = NOW() WHERE id = ?", [session.id]);
      await back(); await until("the sale sent", async () => await unsent() === 0);
      const closed = await one("SELECT * FROM pos_sessions WHERE id = ?", [session.id]);
      assert.equal(Number(closed.expected_cash), 5650); assert.equal(Number(closed.cash_difference), 0); assert.match(closed.closing_notes, /arrived after closing/);
      await sees("Open your cashier session");
      await q("UPDATE pos_sessions SET status = 'OPEN', closed_at = NULL WHERE id = ?", [session.id]);
      await goto("/pos"); await sees("Continue this cashier session?"); await press("Continue session");
    });

    await check("a refused sale stays, does not hold up the next one, and can be tried again or settled by hand", async () => {
      await cut();
      await sell([NIVEA]); await sees("Sale saved"); await press("New sale");
      await sell([VITAMIN]); await sees("Sale saved"); await press("New sale");
      const before = await orders();
      const waiting = (await kept()).filter((entry) => entry.status === "WAITING");
      await q("INSERT INTO orders (order_number, checkout_token, customer_name, phone, fulfilment_method, subtotal, total) VALUES ('CLASH', ?, 'x', 'x', 'PICKUP', 1, 1)", [waiting[0].id]);
      await back(); await sees("could not be recorded"); await until("the sale behind it sent", async () => await unsent() === 1);
      assert.equal(await orders(), before + 2, "the sale behind it went through"); assert.equal(await unsent(), 1);
      await press("See sales"); await sees("Needs your attention"); await picture("refused");
      await press("Try again"); await until("refused again", async () => { const entry = (await kept()).find(({ id }) => id === waiting[0].id); return entry.status === "REFUSED" && !(await page(() => document.body.innerText.includes("Waiting to be sent"))); });
      await press("Settle by hand"); await type('input[aria-label="What was done about this sale?"]', "Entered again by hand"); await press("Take off this computer");
      await until("the sale off the till", async () => await unsent() === 0);
      const copy = await one("SELECT metadata FROM activity_logs WHERE action = 'POS_OFFLINE_SALE_SET_ASIDE'");
      assert.match(JSON.stringify(copy.metadata), /Nivea Natural Glow/, "a full copy is kept on the server");
      await press("Close", '[aria-label="Sales on this computer"]');
    });

    await check("a new version loads by itself, but never during a sale", async () => {
      await add(NIVEA); newVersion = "testversion2";
      await cut(); await back(); await sees("Online");
      await until("the new version noticed", () => page(() => sessionStorage.getItem("healthfield:pos:new-version") === "testversion2"));
      await sleep(2500);
      assert.notEqual(await page(() => document.querySelector("[data-till-version]").dataset.tillVersion), "testversion2", "not while something is being sold");
      await press("Clear");
      await until("the new version", () => page(() => document.querySelector("[data-till-version]")?.dataset.tillVersion === "testversion2"));
      await sees("Start a new sale"); await sleep(2500);
      assert.equal(await page(() => performance.getEntriesByType("navigation")[0].type), "reload");
    });

    await check("another cashier's sales wait for their owner, unless an administrator sends them", async () => {
      await cut(); await sell([NIVEA]); await sees("Sale saved"); await press("New sale");
      mode = "up"; await signIn("brian@example.test"); await goto("/staff"); await sleep(2500);
      assert.equal(await unsent(), 1);
      await signIn("owner@example.test"); await goto("/pos"); await sees("Open your cashier session"); await press("See sales"); await sees("Sent when Amina signs in");
      await press("Also send other cashiers' sales"); await until("the sale sent", async () => await unsent() === 0);
      assert.equal((await one("SELECT cashier_id FROM orders ORDER BY id DESC LIMIT 1")).cashier_id, amina, "it stays Amina's sale");
    });

    await check("signing out warns, clears the shop's figures, and keeps the unsent sale", async () => {
      await signIn("amina@example.test"); await goto("/pos"); await sees("Continue this cashier session?"); await press("Continue session"); await cut();
      await sell([NIVEA]); await sees("Sale saved"); await press("New sale");
      // Held back here, so that it is still waiting when the cashier signs out.
      mode = "drop"; await goto("/staff"); await until("the back office", () => page(() => Boolean(document.querySelector('form[action="/api/auth/logout"]')) && document.readyState === "complete")); await sleep(1500);
      dialogs = [];
      await page(() => document.querySelector('form[action="/api/auth/logout"] button').click());
      await until("the warning", () => dialogs.some((words) => /not reached the server/.test(words)));
      await until("signed out", () => page(() => !location.pathname.startsWith("/staff")));
      const till = await kept();
      assert.equal(till.filter((entry) => entry.status === "WAITING").length, 1); assert.equal(till.filter((entry) => entry.status === "SENT" && entry.paid !== false).length, 0);
      mode = "down"; await goto("/pos"); await sees("no saved till for you yet"); await sees("safely kept on this computer");
      mode = "up"; await signIn("amina@example.test"); await goto("/pos"); await until("the sale sent", async () => await unsent() === 0);
    });

    await check("Healthfield POS can be installed, and in its own window it is the till and nothing else", async () => {
      await goto("/staff/sales"); await until("Download POS on the website's till", () => page(() => document.querySelector('a[href="/pos/download"]')?.innerText.includes("Download POS")));
      await goto("/pos/download"); await sees("Install on this computer"); await sleep(500); await picture("download");
      const { url: manifest, errors, data } = await send("Page.getAppManifest");
      assert.match(manifest, /\/pos\.webmanifest$/); assert.deepEqual(errors, []); assert.equal(JSON.parse(data).name, "Healthfield POS");
      // A private window is the one objection a test browser may have; anything else would hide the install offer.
      const { installabilityErrors } = await send("Page.getInstallabilityErrors");
      assert.deepEqual(installabilityErrors.filter(({ errorId }) => errorId !== "in-incognito"), []);
      await press("Install on this computer"); await sleep(300); await picture("download-by-hand");
      // The window an installed app has: no address bar, and the page is told so.
      await killChrome(); await openChrome(`--app=${origin}/pos`); await goto("/pos");
      assert.equal(await page(() => matchMedia("(display-mode: standalone)").matches), true); await sees("Continue this cashier session?"); await picture("app-session"); await press("Continue session"); await sees("Sign out"); await picture("app-till");
      assert.ok(!/Leave POS|Download POS|Show menu/.test(await text()));
      await cut(); dialogs = []; await press("Sign out"); await until("the refusal", () => dialogs.some((words) => /needs internet/.test(words)));
      await back(); await sees("Online"); await press("Sign out"); await until("the sign-in", () => page(() => location.pathname === "/login"));
      await killChrome(); await openChrome();
    });

    await check("customers' offline page and the rest of the website's worker are as before", async () => {
      mode = "down"; await goto("/shop"); await until("the offline page", () => page(() => document.body.innerText.length > 0 && !document.querySelector("[data-till-version]") && location.pathname === "/shop"));
      assert.equal(await page(async () => Boolean(await (await caches.open("healthfield-offline-1")).match("/offline.html"))), true);
      mode = "up";
    });
  }

  const twice = await q("SELECT checkout_token FROM orders WHERE checkout_token IS NOT NULL GROUP BY checkout_token HAVING COUNT(*) > 1");
  assert.equal(twice.length, 0);
  console.log(`\nAll ${passed} checks passed.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  socket?.close();
  if (chrome) await killChrome().catch(() => undefined);
  if (site && site.exitCode === null) { site.kill(); await new Promise((done) => { site.once("exit", done); setTimeout(done, 5000); }); }
  proxy.close(); proxy.closeAllConnections();
  await db.end();
  await server.query(`DROP DATABASE IF EXISTS \`${name}\``); await server.end();
  await sleep(300);
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { console.warn(`Left behind: ${work}`); }
  process.exit(process.exitCode ?? 0);
}

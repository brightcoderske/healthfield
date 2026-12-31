// Makes an empty copy of the website's database with a few made-up people and orders, for the app's tests.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import mysql from "mysql2/promise";

const root = resolve(import.meta.dirname, "..", "..");
const url = new URL(process.env.TEST_DATABASE_URL || "mysql://root@127.0.0.1:3306/healthfield_ios_test");
const name = url.pathname.slice(1);
// It is emptied first, so it can never be pointed at a real database by mistake.
if (!/^healthfield_ios_test\w*$/.test(name) || !["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("Only a healthfield_ios_test database on this computer may be used.");

const server = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: url.username, password: decodeURIComponent(url.password) });
await server.query(`DROP DATABASE IF EXISTS \`${name}\``);
if (process.argv.includes("--remove")) {
  await server.end();
  console.log(`${name} removed.`);
  process.exit(0);
}
await server.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await server.end();

const db = mysql.createPool({ uri: url.href, connectionLimit: 1 });
await migrate(drizzle(db), { migrationsFolder: resolve(root, "drizzle") });
const catalogue = spawnSync(process.execPath, [resolve(root, "scripts", "seed-admin.mjs")], { cwd: root, env: { ...process.env, DATABASE_URL: url.href }, stdio: "inherit" });
if (catalogue.status !== 0) throw new Error("The catalogue could not be made.");

const password = await bcrypt.hash(process.env.TEST_PASSWORD || "simulator-only-1", 10);
const person = async (email, role, firstName, phone) => (await db.query(
  "INSERT INTO users (email, password_hash, role, first_name, last_name, phone, is_active, email_verified_at) VALUES (?, ?, ?, ?, 'Tester', ?, 1, NOW())",
  [email, password, role, firstName, phone]))[0].insertId;
const customer = await person("customer@example.test", "CUSTOMER", "Amina", "0700000001");
await person("staff@example.test", "STAFF", "Staff", "0700000002");

await db.query("UPDATE products SET image_url = '/healthfield-icon.png'");
// Home shows four at a time and swaps them every few seconds: with more, one is replaced just as a test taps it.
await db.query("UPDATE products SET is_featured = 0 WHERE id > 4");
await db.query("UPDATE site_settings SET phone = '+254 700 000 000', whatsapp = '254700000000', mpesa_till_number = '000000', mpesa_account_name = 'TEST ONLY', online_mpesa_enabled = 0");
const [[product]] = await db.query("SELECT id, name, price FROM products ORDER BY id LIMIT 1");
for (const [number, status] of [["HF-TEST-1", "COMPLETED"], ["HF-TEST-2", "OUT_FOR_DELIVERY"]]) {
  const [{ insertId }] = await db.query(
    "INSERT INTO orders (order_number, customer_id, customer_name, phone, email, fulfilment_method, delivery_area, status, payment_status, amount_paid, subtotal, total) VALUES (?, ?, 'Amina Tester', '0700000001', 'customer@example.test', 'DELIVERY', 'Juja', ?, 'PAID', ?, ?, ?)",
    [number, customer, status, product.price, product.price, product.price]);
  await db.query("INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, line_total) VALUES (?, ?, ?, 1, ?, ?)", [insertId, product.id, product.name, product.price, product.price]);
}
await db.end();
console.log(`${name} is ready.`);

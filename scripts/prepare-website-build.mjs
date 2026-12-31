// Makes a website build from GitHub this server's own, before it goes live:
//   node scripts/prepare-website-build.mjs <folder with the build> <expected commit>
// - the public settings that Next fixes into the pages come from this server's .env;
// - Next's own keys are replaced, because the build can be downloaded by anyone;
// - pages with shop data, which GitHub does not have, are marked as due to be made again.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const [folder, commit] = process.argv.slice(2);
if (!folder || !commit) throw new Error("Usage: prepare-website-build.mjs <folder> <commit>");
const made = readFileSync(join(folder, "COMMIT"), "utf8").trim();
if (made !== commit) throw new Error(`This build is of ${made}, not of ${commit}.`);

const env = parseEnv(readFileSync(resolve(import.meta.dirname, "..", ".env"), "utf8"));
const setting = (name) => (env[name] || "").trim();
const values = {
  API_URL: setting("NEXT_PUBLIC_API_URL") || setting("APP_URL"),
  GOOGLE_MAPS_API_KEY: setting("NEXT_PUBLIC_GOOGLE_MAPS_API_KEY"),
  META_PIXEL_ID: setting("NEXT_PUBLIC_META_PIXEL_ID"),
  GOOGLE_ADS_ID: setting("NEXT_PUBLIC_GOOGLE_ADS_ID"),
};
const changes = [];
for (const [name, value] of Object.entries(values)) {
  // It goes inside quotes in finished scripts and pages.
  if (!/^[\w.:/-]*$/.test(value)) throw new Error(`NEXT_PUBLIC_${name} in .env has characters it should not have.`);
  changes.push([`HF_SETTING_${name}_END`, value]);
  console.log(`  NEXT_PUBLIC_${name}: ${value ? "filled in from .env" : "not set in .env, left empty"}`);
}
const json = (path) => JSON.parse(readFileSync(join(folder, path), "utf8"));
for (const key of Object.values(json("prerender-manifest.json").preview)) changes.push([key, randomBytes(key.length / 2).toString("hex")]);
const actions = json("server/server-reference-manifest.json").encryptionKey;
if (actions) changes.push([actions, randomBytes(Buffer.from(actions, "base64").length).toString("base64")]);

let count = 0;
for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || /\.(woff2?|png|jpe?g|webp|ico|map)$/.test(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  const before = readFileSync(path, "utf8");
  let after = before;
  for (const [from, to] of changes) after = after.replaceAll(from, () => to);
  if (after.includes("HF_SETTING_")) throw new Error(`${path} still has a setting that was not filled in.`);
  if (after !== before) { writeFileSync(path, after); count += 1; }
}

// Next goes by the date of the file.
const long = new Date("2020-01-01");
let due = 0;
for (const [route, { initialRevalidateSeconds }] of Object.entries(json("prerender-manifest.json").routes)) {
  if (!initialRevalidateSeconds) continue;
  due += 1;
  for (const end of ["html", "rsc", "meta", "body"]) {
    const path = join(folder, "server/app", `${route}.${end}`);
    if (existsSync(path)) utimesSync(path, long, long);
  }
}
console.log(`  ${due} pages with shop data will be made again here.`);
console.log(`  ${count} files made this server's own.`);

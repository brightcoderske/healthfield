#!/bin/bash
# Runs the real scripts/deploy.sh on GitHub, as the server will: made-up settings, an empty database, and
# the website started again when the deploy asks for it. Only for GitHub's throwaway machines.
set -Eeuo pipefail
[[ "${GITHUB_ACTIONS:-}" == "true" ]] || { echo "This writes a .env and starts a database; it runs on GitHub only." >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."

sudo systemctl start mysql
mysql -uroot -proot -e "CREATE DATABASE rehearsal CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" 2>/dev/null
cat > .env <<SETTINGS
DATABASE_URL=mysql://root:root@127.0.0.1:3306/rehearsal
APP_URL=http://localhost:3000
API_PUBLIC_URL=http://localhost:3000
NEXT_PUBLIC_API_URL=http://localhost:3000
CORS_ALLOWED_ORIGINS=http://localhost:3000
AUTH_SECRET=$(openssl rand -hex 32)
API_SHARED_SECRET=$(openssl rand -hex 32)
NEXT_PUBLIC_META_PIXEL_ID=1234567890
RUN_MIGRATIONS=false
BACKGROUND_JOBS=false
SETTINGS
printf 'cd "%s"\n' "$PWD" > "$RUNNER_TEMP/activate"

# A product, to see whether pages built without shop data pick it up.
node scripts/migrate-api.mjs
mysql -uroot -proot rehearsal -e "INSERT INTO categories (name, slug) VALUES ('Rehearsal', 'rehearsal'); INSERT INTO products (category_id, name, slug, sku, price) VALUES (LAST_INSERT_ID(), 'Rehearsal', 'rehearsal', 'REHEARSAL', 100)" 2>/dev/null

# Stands in for the host, which starts the website once the new version is in place.
( until [[ -f .healthfield-build.json ]]; do sleep 1; done
  NODE_ENV=production PORT=3000 HOST=127.0.0.1 STORAGE_ROOT="$RUNNER_TEMP/storage" exec node server.cjs ) > "$RUNNER_TEMP/site.log" 2>&1 &
trap 'tail -40 "$RUNNER_TEMP/site.log"' ERR

# An older build in place, as on the server.
mkdir -p .next && echo old > .next/BUILD_ID
NODE_VENV="$RUNNER_TEMP/activate" STORAGE_ROOT="$RUNNER_TEMP/storage" bash scripts/deploy.sh --no-pull 2>&1 | tee "$RUNNER_TEMP/deploy.log"
grep -q "^VERIFIED" "$RUNNER_TEMP/deploy.log"

page() { curl -fsS --max-time 30 "http://localhost:3000$1"; }
page / >/dev/null; page /shop >/dev/null; page /login >/dev/null; page /pos | grep -q data-till-version
page /about | grep -q 1234567890
page /about | grep -q HF_SETTING_ && { echo "A setting was not filled in." >&2; exit 1; }
# Built without shop data, so they must be made again here.
node -e '
const routes = require("./.next/prerender-manifest.json").routes;
for (const path of ["/blog", "/conditions", "/pharmacy/juja", "/sitemap.xml"]) {
  if (!(routes[path]?.initialRevalidateSeconds > 0)) throw new Error(`${path} would stay as it was built, without shop data.`);
}'
page /sitemap.xml | grep -q "/products/" || { echo "The sitemap has no products." >&2; exit 1; }
echo "The rehearsal went well."

#!/bin/bash
# Deploys Healthfield: one app, one folder, one process.
#
#   cPanel "Deploy HEAD Commit" runs this through .cpanel.yml; it can also be run by hand:
#   bash scripts/deploy.sh             first fast-forward to origin/main, then deploy
#   bash scripts/deploy.sh --no-pull   deploy exactly what is checked out now
#
# The storefront and the API are one Node app. The API is built into api-service/dist and is
# started inside the storefront's own process by the root server.cjs, so there is a single
# cPanel Node app, a single .env and a single restart. Where it lives is worked out from where
# this script is, so the checkout can sit in any folder of the cPanel account (~/health_field).
#
# Optional settings, all read from the environment:
#   NODE_VERSION        Node selector version used to find the nodevenv (default 24)
#   NODE_VENV           full path of the nodevenv "bin/activate" to use instead of the guessed one
#   STORAGE_ROOT        persistent uploads/prescriptions (default ~/healthfield-storage)
#   BUILD_ON_SERVER=1   build the storefront here instead of downloading GitHub's build. Needs more memory
#                       than the hosting account has (the build is killed at 2 GB)
#   BUILD_WAIT_SECONDS  how long to wait for GitHub to finish the build (default 1200)
#   BUILD_MEMORY_MB     heap limit for a build on the server (default 1400)
#   INSTALL_DEPS=1      force a dependency install even if pnpm-lock.yaml is unchanged
#
# The storefront is built by GitHub (.github/workflows/website-build.yml) and downloaded while the site
# still runs; a download that fails touches nothing.
#
# The order is chosen so that a failure leaves the running site as it was: the app is stopped,
# everything is built and checked, the database is migrated, and only then are the new builds
# swapped in. A failed build or migration puts the previous storefront build back.
set -Eeuo pipefail

SCRIPT_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(cd "${SCRIPT_DIRECTORY}/.." && pwd)"
APP_ROOT="${REPOSITORY_ROOT}"
API_ROOT="${REPOSITORY_ROOT}/api-service"

# Bring the checkout up to date with main first, then run the (possibly updated) script again.
# If GitHub cannot be reached, deploy what is checked out; if the checkout cannot fast-forward
# (local changes or a diverged branch), stop rather than deploy something unexpected.
if [[ "${1:-}" != "--no-pull" && "${DEPLOY_ALREADY_PULLED:-0}" != "1" ]]; then
  if git -C "${REPOSITORY_ROOT}" fetch origin main; then
    git -C "${REPOSITORY_ROOT}" merge --ff-only origin/main || { echo "deploy: the checkout cannot fast-forward to origin/main; resolve it by hand or use --no-pull." >&2; exit 1; }
  else
    echo "deploy: could not fetch origin/main; deploying what is checked out." >&2
  fi
  DEPLOY_ALREADY_PULLED=1 exec bash "${SCRIPT_DIRECTORY}/deploy.sh"
fi

ACCOUNT_HOME="${HOME:-$(cd ~ && pwd)}"
NODE_VERSION="${NODE_VERSION:-24}"
STORAGE_ROOT="${STORAGE_ROOT:-${ACCOUNT_HOME}/healthfield-storage}"
BUILD_MEMORY_MB="${BUILD_MEMORY_MB:-1400}"

RELEASE_STAGE="${API_ROOT}/.release.next"
RELEASE_PREVIOUS="${API_ROOT}/.release.previous"
STOREFRONT_BUILD="${APP_ROOT}/.next"
STOREFRONT_PREVIOUS="${APP_ROOT}/.next.previous"
DEPENDENCY_MARKER="${API_ROOT}/.pnpm-lock.sha256"

# cPanel keeps the app's tools in ~/nodevenv/<application root relative to the home folder>/<version>.
RELATIVE_ROOT="${REPOSITORY_ROOT#"${ACCOUNT_HOME}"/}"
NODE_VENV="${NODE_VENV:-${ACCOUNT_HOME}/nodevenv/${RELATIVE_ROOT}/${NODE_VERSION}/bin/activate}"

fail() { echo "deploy: $*" >&2; exit 1; }

# ---------------------------------------------------------------- checks before touching anything
if [[ ! -f "${APP_ROOT}/.env" ]]; then
  fail "missing ${APP_ROOT}/.env. The server-managed environment file must stay in place."
fi
[[ -f "${NODE_VENV}" ]] || fail "no Node.js environment found at ${NODE_VENV}. Create the Node.js app in cPanel first, or set NODE_VENV."

set +u
# shellcheck disable=SC1090
source "${NODE_VENV}"
set -u

export NODE_ENV=production
export CI=true
export NEXT_TELEMETRY_DISABLED=1
export PNPM_CONFIG_NETWORK_CONCURRENCY=1
export PNPM_CONFIG_CHILD_CONCURRENCY=1
export PNPM_CONFIG_PACKAGE_IMPORT_METHOD=copy
export PNPM_MAX_WORKERS=1
export GOMAXPROCS=1

if command -v pnpm >/dev/null 2>&1; then
  PNPM_COMMAND=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
  PNPM_COMMAND=(corepack pnpm)
else
  PNPM_COMMAND=(npx --yes pnpm@11.9.0)
fi

# Work from the account home while looking for processes, so this script's own folder is not
# mistaken for an app that needs stopping.
cd "${ACCOUNT_HOME}"

if git -C "${REPOSITORY_ROOT}" rev-parse HEAD >/dev/null 2>&1; then
  DEPLOY_COMMIT="$(git -C "${REPOSITORY_ROOT}" rev-parse HEAD)"
else
  DEPLOY_COMMIT="unknown"
fi
DEPLOY_SHORT_COMMIT="${DEPLOY_COMMIT:0:7}"
echo "Deploying ${DEPLOY_SHORT_COMMIT} from ${REPOSITORY_ROOT} at $(date -u +%Y-%m-%dT%H:%M:%SZ)."

# ---------------------------------------------------------------- the storefront, built by GitHub
# Done before the app is stopped, so waiting for GitHub does not take the site offline.
WEBSITE_STAGE="${APP_ROOT}/.website-build"
if [[ "${BUILD_ON_SERVER:-0}" != "1" ]]; then
  if [[ -z "${WEBSITE_BUILD_URL:-}" ]]; then
    REPOSITORY="$(git -C "${REPOSITORY_ROOT}" remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git/?$##')"
    WEBSITE_BUILD_URL="https://github.com/${REPOSITORY}/releases/download/website-build/website-${DEPLOY_COMMIT}.tar.gz"
  fi
  rm -rf "${WEBSITE_STAGE}"
  mkdir -p "${WEBSITE_STAGE}"
  waited=0
  until curl -fsSL --retry 2 --max-time 300 -o "${WEBSITE_STAGE}/build.tar.gz" "${WEBSITE_BUILD_URL}" 2>/dev/null; do
    if (( waited >= ${BUILD_WAIT_SECONDS:-1200} )); then
      rm -rf "${WEBSITE_STAGE}"
      fail "GitHub has no finished build of ${DEPLOY_SHORT_COMMIT}. The site was not touched and is still running. See the Actions page of the repository on GitHub."
    fi
    if (( waited % 60 == 0 )); then echo "Waiting for GitHub to finish building ${DEPLOY_SHORT_COMMIT} (${waited} s). The site is still running."; fi
    sleep 20
    waited=$((waited + 20))
  done
  tar -xzf "${WEBSITE_STAGE}/build.tar.gz" -C "${WEBSITE_STAGE}"
  rm -f "${WEBSITE_STAGE}/build.tar.gz"
  test -s "${WEBSITE_STAGE}/.next/BUILD_ID"
  echo "Downloaded GitHub's build of ${DEPLOY_SHORT_COMMIT}."
  node "${SCRIPT_DIRECTORY}/prepare-website-build.mjs" "${WEBSITE_STAGE}/.next" "${DEPLOY_COMMIT}"
fi

# ---------------------------------------------------------------- stop the app
# LiteSpeed sometimes leaves lsnode workers alive after an app is stopped. Only processes whose
# working directory is exactly the app's folder and that are Node processes are touched, so a
# terminal someone left open in the folder is safe — and never this script or anything that
# started it.
PROTECTED_PIDS=" $$ "
walk_pid="$$"
while [[ -n "${walk_pid}" && "${walk_pid}" != "0" && "${walk_pid}" != "1" ]]; do
  # The parent is the second field after the ")" that closes the command name.
  walk_pid="$(sed 's/.*) //' "/proc/${walk_pid}/stat" 2>/dev/null | awk '{print $2}' || true)"
  if [[ -n "${walk_pid}" && "${walk_pid}" != "0" ]]; then PROTECTED_PIDS+="${walk_pid} "; fi
done

find_workers() {
  local wanted="$1" directory process_cwd pid
  for directory in /proc/[0-9]*; do
    pid="${directory##*/}"
    [[ "${PROTECTED_PIDS}" == *" ${pid} "* ]] && continue
    process_cwd="$(readlink "${directory}/cwd" 2>/dev/null || true)"
    [[ "${process_cwd}" == "${wanted}" ]] || continue
    # LiteSpeed's workers show up as "lsnode:<folder>"; a hand-started one as "node server.cjs".
    if tr '\0' ' ' < "${directory}/cmdline" 2>/dev/null | grep -qi 'node'; then printf '%s\n' "${pid}"; fi
  done
}

stop_app() {
  local label="$1" folder="$2" workers
  workers="$(find_workers "${folder}" | tr '\n' ' ')"
  if [[ -n "${workers// /}" ]]; then
    echo "Stopping lingering ${label} workers (verified by working directory): ${workers}"
    # shellcheck disable=SC2086
    kill -TERM ${workers} 2>/dev/null || true
    sleep 5
  fi
  workers="$(find_workers "${folder}" | tr '\n' ' ')"
  if [[ -n "${workers// /}" ]]; then
    echo "Graceful stop timed out; force-stopping ${label} workers: ${workers}"
    # shellcheck disable=SC2086
    kill -KILL ${workers} 2>/dev/null || true
    sleep 2
  fi
  workers="$(find_workers "${folder}" | tr '\n' ' ')"
  if [[ -n "${workers// /}" ]]; then
    fail "${label} workers keep respawning (${workers}). Stop the ${label} app from cPanel, then run the deploy again."
  fi
  echo "No ${label} workers remain."
}

# The keep-alive cron (curl /health every minute) would wake the app again while it is stopped for the
# build, so the app and the build would compete for the account's 100 processes and 2 GB. The cron skips
# its call while this file is fresh (see DEPLOYMENT.md); it is removed whenever this script ends, and a
# copy left by a deploy that was killed outright is ignored by the cron after 20 minutes.
DEPLOY_FLAG="${APP_ROOT}/tmp/deploying"
mkdir -p "${APP_ROOT}/tmp"
touch "${DEPLOY_FLAG}"
clear_deploy_flag() { rm -f "${DEPLOY_FLAG}" 2>/dev/null || true; }
# Until the full exit handler below takes over, any exit still clears the flag.
trap clear_deploy_flag EXIT

stop_app "Healthfield" "${APP_ROOT}"
# The retired API-only app can leave a worker behind after it is stopped in cPanel. It runs old code
# and its own copy of the scheduled jobs, and it uses up the account's process allowance.
stop_app "legacy API" "${API_ROOT}"

# ---------------------------------------------------------------- report what is running, on every exit
# From here on the app is stopped, so every way out of this script, success or failure, ends by asking
# the live site what it is running and saying so plainly. A failure puts the previous build back first.
SITE_URL="${SITE_URL:-$(sed -n 's/^APP_URL=//p' "${APP_ROOT}/.env" 2>/dev/null | head -1 | tr -d "\"' \r")}"
SITE_URL="${SITE_URL:-https://www.healthfieldpharmacy.co.ke}"
SITE_URL="${SITE_URL%/}"
SITE_RUNNING=""
VERIFY_SECONDS="${VERIFY_SECONDS:-90}"
VERIFY_INTERVAL="${VERIFY_INTERVAL:-5}"
STOREFRONT_REPLACED=0
SWAPPED=0
REPORTED=0

site_commit() {
  # The commit /health reports, or nothing if the site does not answer.
  curl -fsS --max-time 15 "${SITE_URL}/health" 2>/dev/null | grep -o '"commit":"[0-9a-f]*"' | head -1 | sed 's/.*:"\(.*\)"/\1/' || true
}

# verify_site <expected commit, or empty for any>: waits up to VERIFY_SECONDS (90) for the site to answer. The first
# request is also what makes Passenger start the app again after the restart file was touched.
verify_site() {
  local expected="${1:-}" waited=0 seen=""
  SITE_RUNNING=""
  if ! command -v curl >/dev/null 2>&1; then return 2; fi
  while (( waited <= VERIFY_SECONDS )); do
    seen="$(site_commit)"
    if [[ -n "${seen}" && ( -z "${expected}" || "${seen}" == "${expected}" ) ]]; then SITE_RUNNING="${seen}"; return 0; fi
    SITE_RUNNING="${seen}"
    sleep "${VERIFY_INTERVAL}"
    waited=$((waited + VERIFY_INTERVAL))
  done
  return 1
}

restore_storefront() {
  # Runs when anything fails after the storefront build was started: the previous build goes back
  # so the site is not left with a half-written one.
  if [[ "${STOREFRONT_REPLACED}" == "1" ]]; then
    if [[ -d "${STOREFRONT_PREVIOUS}" ]]; then
      echo "Restoring the previous storefront build." >&2
      rm -rf "${STOREFRONT_BUILD}"
      mv "${STOREFRONT_PREVIOUS}" "${STOREFRONT_BUILD}" && echo "The previous storefront build is back in place." >&2
    else
      echo "There was no previous storefront build to put back." >&2
    fi
    STOREFRONT_REPLACED=0
  fi
}

report_site() {
  [[ "${REPORTED}" == "1" ]] && return 0
  REPORTED=1
  # The app was stopped for the deploy; this asks Passenger to start it again from what is in place now.
  touch "${APP_ROOT}/tmp/restart.txt" 2>/dev/null || true
  echo "Checking the running site (${SITE_URL}/health)..." >&2
  verify_site ""
  local state=$?
  if [[ ${SWAPPED} -eq 1 ]]; then
    echo "NOTE: the new version had already been swapped in when this failed, so nothing was put back." >&2
  fi
  if [[ ${state} -eq 0 ]]; then
    if [[ ${SWAPPED} -eq 1 ]]; then
      echo "The site is running ${SITE_RUNNING:0:7}." >&2
    else
      echo "RESTORE COMPLETED: the site is running ${SITE_RUNNING:0:7}, the version it had before this deploy. Nothing on the live site changed." >&2
    fi
  elif [[ ${state} -eq 2 ]]; then
    echo "curl is not available, so the running site could not be checked. Open ${SITE_URL}/health to confirm it." >&2
  else
    echo "The site did not answer within ${VERIFY_SECONDS} seconds. Start the app from cPanel > Setup Node.js App, then open ${SITE_URL}/health." >&2
  fi
}

on_exit() {
  local status=$?
  trap - EXIT
  set +e
  if [[ ${status} -ne 0 ]]; then
    echo "deploy: FAILED with exit code ${status}; the deploy of ${DEPLOY_SHORT_COMMIT} did not complete." >&2
    restore_storefront
    report_site
  fi
  clear_deploy_flag
  # Defined further down; a failure before that point has nothing to stop.
  if declare -F stop_resource_log >/dev/null; then stop_resource_log; fi
  rm -rf "${RELEASE_STAGE}" 2>/dev/null
  exit ${status}
}
trap on_exit EXIT

cd "${REPOSITORY_ROOT}"

# ---------------------------------------------------------------- dependencies (shared by both apps)
LOCK_FINGERPRINT="$(sha256sum pnpm-lock.yaml | awk '{print $1}')"
INSTALLED_FINGERPRINT="$(cat "${DEPENDENCY_MARKER}" 2>/dev/null || true)"
if [[ -d node_modules && -z "${INSTALLED_FINGERPRINT}" && "${INSTALL_DEPS:-0}" != "1" ]]; then
  echo "Bootstrapping the dependency marker from the existing installation."
  printf '%s\n' "${LOCK_FINGERPRINT}" > "${DEPENDENCY_MARKER}"
  INSTALLED_FINGERPRINT="${LOCK_FINGERPRINT}"
fi
if [[ "${INSTALL_DEPS:-0}" == "1" || ! -d node_modules || "${LOCK_FINGERPRINT}" != "${INSTALLED_FINGERPRINT}" ]]; then
  echo "Dependencies changed or are missing; installing with cPanel-safe limits..."
  "${PNPM_COMMAND[@]}" install --frozen-lockfile --prod=false --network-concurrency=1 --child-concurrency=1
  printf '%s\n' "${LOCK_FINGERPRINT}" > "${DEPENDENCY_MARKER}"
else
  echo "Dependency lockfile unchanged; using the existing installation."
fi

# ---------------------------------------------------------------- build everything first
rm -rf "${RELEASE_STAGE}"
mkdir -p "${RELEASE_STAGE}"

echo "Type-checking the API..."
"${PNPM_COMMAND[@]}" run check:api

echo "Building the API into an isolated release stage..."
HEALTHFIELD_API_OUTPUT="${RELEASE_STAGE}/dist" \
HEALTHFIELD_API_DRIZZLE_OUTPUT="${RELEASE_STAGE}/drizzle" \
node scripts/build-api.mjs
test -s "${RELEASE_STAGE}/dist/server.mjs"
test -d "${RELEASE_STAGE}/drizzle"

rm -rf "${STOREFRONT_PREVIOUS}"
if [[ -d "${STOREFRONT_BUILD}" ]]; then mv "${STOREFRONT_BUILD}" "${STOREFRONT_PREVIOUS}"; fi
STOREFRONT_REPLACED=1
if [[ "${BUILD_ON_SERVER:-0}" != "1" ]]; then
  echo "Putting GitHub's build in place."
  mv "${WEBSITE_STAGE}/.next" "${STOREFRONT_BUILD}"
  rm -rf "${WEBSITE_STAGE}"
else
echo "Building the storefront (heap limit ${BUILD_MEMORY_MB} MB)..."
# Next keeps its build cache in .next/cache, which the move above takes away. Keep it in a folder of
# its own and link it back in, so the next deploy rebuilds only what changed. FRESH_BUILD=1 clears it.
BUILD_CACHE="${APP_ROOT}/.build-cache"
if [[ "${FRESH_BUILD:-0}" == "1" ]]; then rm -rf "${BUILD_CACHE}"; fi
mkdir -p "${BUILD_CACHE}" "${STOREFRONT_BUILD}"
ln -sfn "${BUILD_CACHE}" "${STOREFRONT_BUILD}/cache"
# The account sometimes refuses to start a worker for a moment (EAGAIN) when other processes are busy.
# That passes on its own, so the build is tried up to three times before the deploy is given up.
#
# The account counts every thread against its process limit (100), and Next's Rust compiler starts one
# worker thread per CPU it can see, which is 64 on this host. TOKIO_WORKER_THREADS and
# RAYON_NUM_THREADS do not reach it (the running app showed 64 of them with both set). The number of
# CPUs a process can see is what sizes the pool, so the build is pinned to two CPUs when taskset can do
# that here. If it cannot, the build runs as before.
PIN_CPU=()
if command -v taskset >/dev/null 2>&1 && taskset -c 0,1 true >/dev/null 2>&1; then
  PIN_CPU=(taskset -c 0,1)
  echo "Pinning the storefront build to 2 CPUs so the compiler's thread pool stays small."
else
  echo "taskset is not usable here; the storefront build will see every CPU and start a large thread pool."
fi
account_threads() { ps -eLo pid -u "$(id -un)" 2>/dev/null | tail -n +2 | wc -l | tr -d ' ' || true; }

# While the build runs, a line every 15 seconds: the account's threads (its limit is 100), its memory
# (the limit is 2 GB) and which programs hold the most threads. When the account fills up, a second SSH
# window cannot even open to look, so the log is the only place this can be seen afterwards. It only
# reads; if the account is too full to run ps for a moment, that line is simply skipped.
RESOURCE_LOG_PID=""
resource_snapshot() {
  local user threads memory busiest
  user="$(id -un)"
  threads="$(account_threads)"
  memory="$(ps -u "${user}" -o rss= 2>/dev/null | awk '{ total += $1 } END { printf "%d", total / 1024 }' || true)"
  busiest="$(ps -eLo comm= -u "${user}" 2>/dev/null | sort | uniq -c | sort -rn | head -5 | awk '{ printf "%s x%s, ", $2, $1 }' || true)"
  [[ -n "${threads}" ]] && echo "  [resources $(date -u +%H:%M:%S)] threads ${threads}/100, memory ${memory:-?} MB of 2048; most threads: ${busiest%, }"
}
start_resource_log() {
  ( while sleep 15; do resource_snapshot || true; done ) &
  RESOURCE_LOG_PID=$!
}
stop_resource_log() {
  if [[ -n "${RESOURCE_LOG_PID}" ]]; then kill "${RESOURCE_LOG_PID}" 2>/dev/null || true; wait "${RESOURCE_LOG_PID}" 2>/dev/null || true; RESOURCE_LOG_PID=""; fi
}
BUILD_ATTEMPT=1
echo "Threads in use by this account before the build: $(account_threads) of 100."
resource_snapshot || true
start_resource_log
until LOW_RESOURCE_BUILD=1 RAYON_NUM_THREADS=1 UV_THREADPOOL_SIZE=2 NODE_OPTIONS="--max-old-space-size=${BUILD_MEMORY_MB}" ${PIN_CPU[@]+"${PIN_CPU[@]}"} "${PNPM_COMMAND[@]}" run build; do
  if (( BUILD_ATTEMPT >= 3 )); then echo "deploy: the storefront build failed ${BUILD_ATTEMPT} times." >&2; exit 1; fi
  BUILD_ATTEMPT=$((BUILD_ATTEMPT + 1))
  echo "deploy: the storefront build failed (often a momentary process limit); threads in use by this account now: $(account_threads) of 100; trying again in 20 seconds (attempt ${BUILD_ATTEMPT} of 3)..." >&2
  sleep 20
done
stop_resource_log
resource_snapshot || true
fi
test -s "${STOREFRONT_BUILD}/BUILD_ID"

# ---------------------------------------------------------------- database
echo "Applying database migrations before the runtime swap..."
node scripts/migrate-api.mjs

# ---------------------------------------------------------------- swap in the new builds
COMPLETED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
build_record() {
  printf '{"commit":"%s","builtAt":"%s","buildMode":"cpanel-source"}\n' "${DEPLOY_COMMIT}" "${COMPLETED_AT}"
}

rm -rf "${RELEASE_PREVIOUS}"
mkdir -p "${RELEASE_PREVIOUS}"
if [[ -d "${API_ROOT}/dist" ]]; then mv "${API_ROOT}/dist" "${RELEASE_PREVIOUS}/dist"; fi
if [[ -d "${API_ROOT}/drizzle" ]]; then mv "${API_ROOT}/drizzle" "${RELEASE_PREVIOUS}/drizzle"; fi
mv "${RELEASE_STAGE}/dist" "${API_ROOT}/dist"
mv "${RELEASE_STAGE}/drizzle" "${API_ROOT}/drizzle"
SWAPPED=1
# The API reads this from the app's folder (/health reports it).
build_record > "${APP_ROOT}/.healthfield-build.json"
STOREFRONT_REPLACED=0

# ---------------------------------------------------------------- persistent files
mkdir -p "${STORAGE_ROOT}/uploads/products" "${STORAGE_ROOT}/prescriptions" "${APP_ROOT}/tmp"
chmod 750 "${STORAGE_ROOT}" "${STORAGE_ROOT}/uploads" "${STORAGE_ROOT}/uploads/products" "${STORAGE_ROOT}/prescriptions"
if [[ -d "${APP_ROOT}/public/uploads/products" ]]; then
  cp -an "${APP_ROOT}/public/uploads/products/." "${STORAGE_ROOT}/uploads/products/"
fi

# ---------------------------------------------------------------- ask Passenger to start it again
# Touching tmp/restart.txt is the supported way to make a cPanel Node app restart; it is harmless
# if the app is not registered yet.
clear_deploy_flag
touch "${APP_ROOT}/tmp/restart.txt"

echo "Deployed ${DEPLOY_SHORT_COMMIT} at ${COMPLETED_AT}."
echo "  App: ${APP_ROOT} (previous API release in ${RELEASE_PREVIOUS}, previous storefront build in ${STOREFRONT_PREVIOUS})"

# Ask the live site rather than leaving that to the person reading this log. Passenger starts the app on
# the first request after the restart file was touched, so this is also what brings it back.
echo "Checking the running site (${SITE_URL}/health)..."
verify_site "${DEPLOY_COMMIT}"
case $? in
  0)
    # GitHub built these without the shop's data. The first request makes each again; the second shows it is there.
    for path in /blog /conditions /sitemap.xml /pharmacy/juja /pharmacy/nairobi /pharmacy/nairobi-cbd /pharmacy/thika /pharmacy/thika-road /pharmacy/kahawa-west; do
      curl -fsS -o /dev/null --max-time 30 "${SITE_URL}${path}" 2>/dev/null || true
    done
    sleep 5
    echo "VERIFIED: the site is running ${DEPLOY_SHORT_COMMIT}. Deploy completed." ;;
  2) echo "Deploy completed, but curl is not available to check the site. Open ${SITE_URL}/health and look for ${DEPLOY_SHORT_COMMIT}." ;;
  *)
    if [[ -n "${SITE_RUNNING}" ]]; then
      REPORTED=1
      echo "deploy: the site answers but still reports ${SITE_RUNNING:0:7}, not ${DEPLOY_SHORT_COMMIT}. Restart the app from cPanel > Setup Node.js App, then open ${SITE_URL}/health." >&2
      exit 1
    fi
    echo "WARNING: the new version is in place but the site did not answer within ${VERIFY_SECONDS} seconds. Start the app from cPanel > Setup Node.js App, then open ${SITE_URL}/health and look for ${DEPLOY_SHORT_COMMIT}." >&2
    ;;
esac

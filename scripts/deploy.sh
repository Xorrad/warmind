#!/usr/bin/env bash
# Deploy the latest `main` on the server (shared hosting, Apache + PHP):
# fetch, build the website folder next to the live one, swap them, check
# the API answers. If it does not, put the previous folder back.
#
# Nothing keeps running afterwards: Apache serves the files and runs the
# PHP API on each request. Node.js is only used here, for the build.
#
# Run on the server (GitHub Actions calls it over SSH, with a key that can
# only run this script). Paths:
#   WARMIND_DIR   the git checkout (default ~/warmind)
#   WARMIND_SITE  the website folder, the subdomain's document root
#                 (default <checkout>/public); rebuilt on every deploy
#   WARMIND_URL   where to check it (default https://warmind.wallball.fun)
#   NODE_BIN      folder of the node binary (default ~/opt/node/bin)
# The settings (.env) and the database (data/) stay in the checkout,
# outside the website folder.
#
# Everything is inside main(): bash reads a script as it runs, and
# `git reset` below replaces this very file.
set -euo pipefail

main() {
    local app_dir=${WARMIND_DIR:-$HOME/warmind}
    local site=${WARMIND_SITE:-$app_dir/public}
    local url=${WARMIND_URL:-https://warmind.wallball.fun}
    export PATH="${NODE_BIN:-$HOME/opt/node/bin}:$PATH"

    mkdir -p "$app_dir/data"
    chmod 700 "$app_dir/data"
    # One deploy at a time
    exec 9>"$app_dir/data/deploy.lock"
    if ! flock -n 9; then
        echo "Another deploy is running." >&2
        exit 1
    fi

    cd "$app_dir"
    local previous
    previous=$(git rev-parse HEAD)
    git fetch --quiet origin main
    git reset --hard --quiet origin/main
    echo "Deploying $(git log -1 --format='%h %s') (previous: ${previous:0:7})"

    # Build next to the live folder (same disk: the swap is two renames)
    rm -rf "$site.next"
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
    node scripts/build-site.js "$site.next"

    rm -rf "$site.prev"
    [ -e "$site" ] && mv "$site" "$site.prev"
    mv "$site.next" "$site"

    # (a loop, not curl --retry-all-errors: the server's curl is too old)
    local try
    for try in 1 2 3 4 5; do
        if curl -fsS --max-time 10 "$url/api/health"; then
            echo
            echo "Deployed $(git rev-parse --short HEAD)."
            return 0
        fi
        sleep 2
    done

    echo "The new version failed: rolling back to ${previous:0:7}." >&2
    rm -rf "$site.failed"
    mv "$site" "$site.failed"
    [ -e "$site.prev" ] && mv "$site.prev" "$site"
    git reset --hard --quiet "$previous"
    exit 1
}

main "$@"

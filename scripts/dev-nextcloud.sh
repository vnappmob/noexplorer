#!/usr/bin/env bash
# Nextcloud / WebDAV for developing and testing the WebDAV provider (webdav.rs), without Docker.
#
# Nextcloud runs on the home server; this script only checks it and seeds it. Use a dedicated test
# user there: `seed` and `nextcloud_roundtrip` write at that user's root (Projects/, rt/…).
# Put the server and user in scripts/.dev-home.env (git-ignored) or the environment:
#
#   NOEXPLORER_TEST_NEXTCLOUD=https://cloud.home.example   # the server (no /remote.php/…)
#   NOEXPLORER_TEST_DAV_USER=noexplorer-dev                 # a test user, not your own account
#   NOEXPLORER_TEST_DAV_PASS=…                              # its app password
#
#   ./scripts/dev-nextcloud.sh up      # check the server answers and the login works
#   ./scripts/dev-nextcloud.sh seed    # Projects/ with a few files under the test user
#   ./scripts/dev-nextcloud.sh clean   # delete what seed and the tests made (to the server's trash bin)
#   ./scripts/dev-nextcloud.sh env     # print the NOEXPLORER_TEST_* variables for `cargo test`
#
# Plain WebDAV (not Nextcloud) works locally with rclone (brew install rclone):
#
#   ./scripts/dev-nextcloud.sh webdav-up     # http://localhost:8080/ (user dev / NoExplorer-dev-2026!)
#   ./scripts/dev-nextcloud.sh webdav-down   # stop it and delete its data
#
# Secrets never go on a command line: curl reads them from a private temp config file.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
[ -f "$SCRIPTS/.dev-home.env" ] && . "$SCRIPTS/.dev-home.env"

SERVER=${NOEXPLORER_TEST_NEXTCLOUD:-}
SERVER=${SERVER%/}
USER_NAME=${NOEXPLORER_TEST_DAV_USER:-}
PASS=${NOEXPLORER_TEST_DAV_PASS:-}

AUTH=$(mktemp)
trap 'rm -f "$AUTH"' EXIT
chmod 600 "$AUTH"

need_server() {
  if [ -z "$SERVER" ] || [ -z "$USER_NAME" ] || [ -z "$PASS" ]; then
    echo "Set NOEXPLORER_TEST_NEXTCLOUD, NOEXPLORER_TEST_DAV_USER and NOEXPLORER_TEST_DAV_PASS" >&2
    echo "(in scripts/.dev-home.env or the environment) to the home server's Nextcloud test user." >&2
    exit 1
  fi
  printf 'user = "%s:%s"\n' "$USER_NAME" "$PASS" > "$AUTH"
  DAV="$SERVER/remote.php/dav/files/$(printf %s "$USER_NAME" | jq -sRr @uri)"
}

dav() { curl -fsS -K "$AUTH" "$@"; }

# Local plain WebDAV (rclone).
WPORT=${WEBDAV_PORT:-8080}
WDATA=${NOEXPLORER_DEV_DAV_DIR:-${TMPDIR:-/tmp}/noexplorer-dev-webdav}
WPID="$WDATA.pid"
WUSER=dev
WPASS='NoExplorer-dev-2026!'

case "${1:-up}" in
  up | check)
    need_server
    if ! curl -fsS "$SERVER/status.php" | grep -q '"installed":true'; then
      echo "No Nextcloud answering at $SERVER/status.php" >&2
      exit 1
    fi
    dav -X PROPFIND -H 'Depth: 0' "$DAV/" >/dev/null || {
      echo "Nextcloud answers, but the login for $USER_NAME failed." >&2
      exit 1
    }
    echo "Nextcloud at $SERVER, user $USER_NAME: OK.   WebDAV root: $DAV/"
    ;;
  seed)
    need_server
    dav -X MKCOL "$DAV/Projects" >/dev/null 2>&1 || true
    dav -X MKCOL "$DAV/Projects/sub%20folder" >/dev/null 2>&1 || true
    printf 'hello from nextcloud\n' | dav -T - "$DAV/Projects/readme.txt" >/dev/null
    printf 'xin chào' | dav -T - "$DAV/Projects/sub%20folder/ti%E1%BA%BFng%20vi%E1%BB%87t.txt" >/dev/null
    echo "Seeded Projects/ under $USER_NAME."
    ;;
  clean)
    need_server
    for d in Projects rt; do
      dav -X DELETE "$DAV/$d" >/dev/null 2>&1 && echo "Deleted $d/ (in the server's trash bin)." || true
    done
    ;;
  env)
    need_server
    echo "# NOEXPLORER_TEST_NEXTCLOUD / _DAV_USER / _DAV_PASS come from the environment or scripts/.dev-home.env ($SERVER)."
    ;;
  webdav-up)
    command -v rclone >/dev/null || { echo "rclone not found: brew install rclone" >&2; exit 1; }
    if [ -f "$WPID" ] && kill -0 "$(cat "$WPID")" 2>/dev/null; then
      echo "Already running (pid $(cat "$WPID"))."
    else
      mkdir -p "$WDATA"
      # The local dev login is not a secret; rclone reads it from its own environment.
      RCLONE_USER=$WUSER RCLONE_PASS=$WPASS nohup rclone serve webdav "$WDATA" --addr "127.0.0.1:$WPORT" \
        >"$WDATA.log" 2>&1 &
      echo $! > "$WPID"
    fi
    for _ in $(seq 1 30); do
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$WPORT/" || true)" != 000 ] && break
      sleep 1
    done
    echo "WebDAV: http://localhost:$WPORT/   User: $WUSER   Password: $WPASS   Data: $WDATA"
    ;;
  webdav-down)
    if [ -f "$WPID" ]; then kill "$(cat "$WPID")" 2>/dev/null || true; fi
    rm -rf "$WDATA" "$WPID" "$WDATA.log"
    echo "Stopped; data removed."
    ;;
  *)
    echo "usage: $0 up|seed|clean|env|webdav-up|webdav-down" >&2
    exit 2
    ;;
esac

#!/usr/bin/env bash
# S3-compatible server for development and tests, without Docker.
#
#   ./scripts/dev-s3.sh up     # local server on http://localhost:8333 (key: devkey / secret: devsecret123)
#   ./scripts/dev-s3.sh seed   # bucket "demo" with a few sample files
#   ./scripts/dev-s3.sh env    # print the NOEXPLORER_TEST_* variables for `cargo test`
#   ./scripts/dev-s3.sh down   # stop the local server and delete its data
#
# Local: SeaweedFS as a plain process (`brew install seaweedfs`; the same server the Docker setup
# used, so every S3 test passes). Without it, `rclone serve s3` (brew install rclone) is the
# fallback: browsing and simple uploads work, but its multipart answers don't parse in the AWS SDK
# and it has no bucket policies, so s3_roundtrip, s3_resume, s3_folder_size, s3_bucket_policy and
# compare_s3_roundtrip fail against it. Data lives in $NOEXPLORER_DEV_S3_DIR (default: a folder
# under $TMPDIR) and goes away with `down`.
#
# Home server instead: put NOEXPLORER_TEST_ENDPOINT, NOEXPLORER_TEST_KEY and
# NOEXPLORER_TEST_SECRET in scripts/.dev-home.env (git-ignored) or the environment. Then `up` and
# `down` only check the server, and `seed` writes to its bucket "demo".
#
# Secrets never go on a command line: curl reads them from a private temp config file.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
[ -f "$SCRIPTS/.dev-home.env" ] && . "$SCRIPTS/.dev-home.env"

PORT=${PORT:-8333}
LOCAL_EP="http://localhost:$PORT"
EP=${NOEXPLORER_TEST_ENDPOINT:-$LOCAL_EP}
KEY=${NOEXPLORER_TEST_KEY:-devkey}
SECRET=${NOEXPLORER_TEST_SECRET:-devsecret123}
REGION=${NOEXPLORER_TEST_REGION:-us-east-1}
DATA=${NOEXPLORER_DEV_S3_DIR:-${TMPDIR:-/tmp}/noexplorer-dev-s3}
PIDFILE="$DATA.pid"
LOG="$DATA.log"
[ "$EP" = "$LOCAL_EP" ] && LOCAL=1 || LOCAL=0

AUTH=$(mktemp)
trap 'rm -f "$AUTH"' EXIT
chmod 600 "$AUTH"
printf 'user = "%s:%s"\n' "$KEY" "$SECRET" > "$AUTH"

s3() { # s3 <method> <path> [curl args...]
  local m=$1 p=$2
  shift 2
  curl -fsS -X "$m" --aws-sigv4 "aws:amz:$REGION:s3" -K "$AUTH" "$@" "$EP/$p"
}

running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }

wait_ready() {
  printf 'Waiting for S3 on %s' "$EP"
  for _ in $(seq 1 30); do
    # Any HTTP answer will do (unsigned requests get 400 or 403).
    code=$(curl -s -o /dev/null -w '%{http_code}' "$EP/" || true)
    if [ "${code:-000}" != 000 ]; then
      echo " ready."
      return 0
    fi
    printf .
    sleep 1
  done
  echo " no answer." >&2
  return 1
}

case "${1:-up}" in
  up)
    if [ $LOCAL = 0 ]; then
      wait_ready
      echo "Using $EP (from NOEXPLORER_TEST_ENDPOINT): nothing to start."
      exit 0
    fi
    if running; then
      echo "Already running (pid $(cat "$PIDFILE"))."
    elif command -v weed >/dev/null; then
      mkdir -p "$DATA/weed"
      cat > "$DATA/s3.json" <<JSON
{"identities":[{"name":"dev","credentials":[{"accessKey":"$KEY","secretKey":"$SECRET"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
JSON
      # Every bucket is its own collection with its own volumes: small volumes, as many as the
      # disk holds (the tests make a few dozen buckets; the default 8 volumes ran out).
      nohup weed server -ip=127.0.0.1 -ip.bind=127.0.0.1 -dir="$DATA/weed" -s3 -s3.port="$PORT" \
        -s3.config="$DATA/s3.json" -master.port=9333 -volume.port=8081 -filer.port=8888 \
        -volume.max=0 -master.volumeSizeLimitMB=64 >"$LOG" 2>&1 &
      echo $! > "$PIDFILE"
    elif command -v rclone >/dev/null; then
      echo "SeaweedFS not found (brew install seaweedfs): using rclone serve s3, where multipart and policy tests fail." >&2
      mkdir -p "$DATA"
      # The key pair is the local dev one, not a secret.
      nohup rclone serve s3 "$DATA" --addr "127.0.0.1:$PORT" --auth-key "$KEY,$SECRET" \
        --force-path-style --vfs-cache-mode off >"$LOG" 2>&1 &
      echo $! > "$PIDFILE"
    else
      echo "Neither SeaweedFS nor rclone found: brew install seaweedfs" >&2
      exit 1
    fi
    wait_ready || { tail -20 "$LOG" >&2; exit 1; }
    echo "Endpoint: $EP   Access key: $KEY   Secret key: $SECRET   (path-style ON)   Data: $DATA"
    ;;
  seed)
    s3 PUT demo >/dev/null 2>&1 || true
    tmp=$(mktemp -d)
    printf '# Hello from NoExplorer\n\nThis bucket was seeded by scripts/dev-s3.sh.\n' > "$tmp/README.md"
    printf '{"hello":"world"}\n' > "$tmp/data.json"
    head -c 20971520 /dev/urandom > "$tmp/big.bin" # 20 MB, exercises multipart on re-upload
    s3 PUT demo/README.md -T "$tmp/README.md" >/dev/null
    s3 PUT demo/docs/data.json -T "$tmp/data.json" >/dev/null
    s3 PUT demo/backups/big.bin -T "$tmp/big.bin" >/dev/null
    rm -rf "$tmp"
    echo "Seeded bucket 'demo' on $EP."
    ;;
  env)
    if [ $LOCAL = 1 ]; then
      echo "export NOEXPLORER_TEST_ENDPOINT=$EP NOEXPLORER_TEST_KEY=$KEY NOEXPLORER_TEST_SECRET=$SECRET"
    else
      echo "# NOEXPLORER_TEST_* already come from the environment or scripts/.dev-home.env ($EP)."
    fi
    ;;
  down)
    if [ $LOCAL = 0 ]; then
      echo "Using $EP: nothing to stop."
      exit 0
    fi
    if running; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; fi
    rm -rf "$DATA" "$PIDFILE" "$LOG"
    echo "Stopped; data removed."
    ;;
  *)
    echo "usage: $0 up|seed|env|down" >&2
    exit 2
    ;;
esac

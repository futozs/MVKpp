#!/usr/bin/env bash
# Fejlesztői token a mock MVK-hoz: a worker MÁV+-tartalékra vált, ha nincs érvényes
# tokenje. A mock nem ellenőrzi az aláírást, ezért egy aláíratlan, 10 évig érvényes
# JWT elég.  ./tools/dev-token.sh   (a worker fusson a 8090-en)
set -euo pipefail
cd "$(dirname "$0")/.."
ADMIN_KEY=$(grep -E '^ADMIN_KEY=' .env.dev | cut -d= -f2-)
b64() { printf '%s' "$1" | base64 | tr '+/' '-_' | tr -d '=\n'; }
NOW=$(date +%s)
JWT="$(b64 '{"alg":"none","typ":"JWT"}').$(b64 "{\"iat\":$NOW,\"exp\":$((NOW + 315360000)),\"installation-id\":\"dev-mock\"}").devmocksignature"
curl -fsS -X POST -H "x-admin-key: $ADMIN_KEY" --data-binary "$JWT" "http://127.0.0.1:${WORKER_PORT:-8090}/_ingest"
echo

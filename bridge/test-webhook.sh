#!/usr/bin/env bash
# Usage: CLASSFLOW_SECRET=xxxx ./bridge/test-webhook.sh "我的大号" "物理测验拿了 6/7"
set -euo pipefail
URL="${CLASSFLOW_URL:-http://127.0.0.1:3460}/api/wechat/webhook"
SENDER="${1:-我的大号}"
TEXT="${2:-今天有什么安排？}"
BODY=$(node -e 'console.log(JSON.stringify({sender: process.argv[1], text: process.argv[2]}))' "$SENDER" "$TEXT")
curl -sS -X POST "$URL" -H 'content-type: application/json' -H "x-classflow-secret: ${CLASSFLOW_SECRET:?set CLASSFLOW_SECRET}" --data "$BODY"
echo

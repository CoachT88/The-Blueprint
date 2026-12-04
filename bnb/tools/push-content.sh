#!/usr/bin/env bash
# Upload the paid chapters to Workers KV for ONE environment.
#
#   tools/push-content.sh test     -> the bnb-test Worker's KV
#   tools/push-content.sh prod     -> the production bnb Worker's KV
#
# Run `node tools/split.mjs <original-index.html>` first. The two files are
# never committed (this repository is public), so they exist only on the
# machine that ran the split.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  test) ENVFLAG=(--env test) ;;
  prod) ENVFLAG=() ;;
  *) echo "usage: $0 test|prod" >&2; exit 2 ;;
esac
for f in chapters.html tools.js; do [ -s "paid/$f" ] || { echo "paid/$f is missing: run tools/split.mjs first" >&2; exit 1; }; done
npx wrangler kv key put --binding BNB "${ENVFLAG[@]}" --remote "content:chapters.html" --path paid/chapters.html
npx wrangler kv key put --binding BNB "${ENVFLAG[@]}" --remote "content:tools.js" --path paid/tools.js
echo "uploaded paid content to the ${1} KV namespace"

#!/usr/bin/env bash
# Usage: s3a-build.sh <app>   Builds for Node and for Cloudflare with --mode staging, keeps each output and log.
set -u
app=$1; here="$(cd "$(dirname "$0")" && pwd)"; logs=${S3A_LOGS:?set S3A_LOGS to a log directory}; name=${app#s3a-}
cd "$here/$app"; build=$(node -p "require('./check.json').build")
rm -rf .output .output-node .output-cloudflare
for host in node cloudflare; do
  log="$logs/$name-build-$host.log"
  if [ $host = cloudflare ]; then export VITEHUB_HOST=cloudflare; fi
  { echo "\$ ${VITEHUB_HOST:+VITEHUB_HOST=$VITEHUB_HOST }$build --mode staging"; ./node_modules/.bin/$build --mode staging 2>&1 | sed 's/\x1b\[[0-9;]*m//g'; echo "[build exit ${PIPESTATUS[0]}]"; } > "$log"
  [ -d .output ] && mv .output .output-$host
  echo "$host: $(tail -1 "$log"), framework builds: $(grep -c "$(node -p "require('./check.json').builtOnce")" "$log")"
done

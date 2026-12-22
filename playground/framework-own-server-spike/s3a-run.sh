#!/usr/bin/env bash
# Usage: s3a-run.sh <app> <dev|node|worker> <port> [log suffix]   Starts the server and a TLS proxy, runs s3a-check.mjs, stops both by pid.
set -u
app=$1; mode=$2; port=$3; suffix=${4:-}
here="$(cd "$(dirname "$0")" && pwd)"; logs=${S3A_LOGS:?set S3A_LOGS to a log directory}; name=${app#s3a-}$suffix
cd "$here/$app"
tls=$((port + 100))
if ss -ltn | grep -q ":$port \|:$tls "; then echo "port $port or $tls is busy"; exit 2; fi
export VITEHUB_SECRET="$(openssl rand -hex 32)"
dev=$(node -p "require('./check.json').dev")
case $mode in
  dev) cmd="./node_modules/.bin/$dev --mode staging --strictPort --host 127.0.0.1 --port $port" ;;
  node) cmd="node .output-node/server/index.mjs"; export PORT=$port HOST=127.0.0.1 ;;
  worker) w="--config .output-cloudflare/server/wrangler.json --persist-to .wrangler/s3a"
    rm -rf .wrangler/s3a; CI=1 ./node_modules/.bin/wrangler d1 migrations apply DB --local $w > "$logs/$name-worker-migrations.log" 2>&1
    cmd="./node_modules/.bin/wrangler dev $w --port $port --ip 127.0.0.1 --var VITEHUB_SECRET:$VITEHUB_SECRET" ;;
esac
setsid $cmd > "$logs/$name-$mode-server.log" 2>&1 &
pid=$!; echo $pid > "$logs/$name-$mode-server.pid"
certs=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -nodes -keyout $certs/key.pem -out $certs/cert.pem -days 1 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" 2>/dev/null
node "$here/s3a-tls-proxy.mjs" $tls $port $certs/key.pem $certs/cert.pem & proxy=$!
for i in $(seq 1 90); do curl -s -o /dev/null "http://127.0.0.1:$port/about" && break; sleep 1; done
sleep 1
NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 node "$here/s3a-check.mjs" "http://127.0.0.1:$port" "$here/$app" $mode $([ $mode = node ] && echo "https://127.0.0.1:$tls") > "$logs/$name-$mode-check.log" 2>&1; code=$?
[ -n "${S3A_AFTER:-}" ] && (eval "$S3A_AFTER") > "$logs/$name-$mode-after.log" 2>&1
kill $proxy 2>/dev/null; kill -TERM -- -$pid 2>/dev/null; sleep 1; kill -KILL -- -$pid 2>/dev/null; rm -rf $certs
# Astro 7 moves its dev server to a background process of its own when no terminal is attached, so stop what still listens.
left=$(ss -ltnp 2>/dev/null | grep "127.0.0.1:$port " | grep -o "pid=[0-9]*" | cut -d= -f2 | sort -u); [ -n "$left" ] && kill $left && sleep 1
ss -ltn | grep -q ":$port " && echo "PORT $port IS STILL IN USE"
sed -i "s/$VITEHUB_SECRET/<secret>/g; s/\x1b\[[0-9;]*m//g" "$logs/$name-$mode-server.log"
cat "$logs/$name-$mode-check.log"; exit $code

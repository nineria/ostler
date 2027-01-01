#!/bin/sh
# Starts the built ./ostler with one service in an empty home, sets a password and checks that it all works.
set -eu
HOME=$(mktemp -d)
export HOME OSTLER_CONFIG="$HOME/ostler.json" OSTLER_PORT=18090
echo '{"root":"'"$HOME"'","services":[{"id":"demo","name":"Demo","kind":"process","run":"echo hello; exec sleep 1000"}]}' >"$OSTLER_CONFIG"
url=http://127.0.0.1:$OSTLER_PORT
pid=

start() {
  ./ostler >>"$HOME/out.log" 2>&1 &
  pid=$!
}
stop() {
  kill "$pid"
  wait "$pid" || true
  pid=
}
trap '[ -z "$pid" ] || stop; cat "$HOME/out.log"' EXIT

# wait_for <what> <command>: tries for 15 seconds
wait_for() {
  for _ in $(seq 1 30); do
    if sh -c "$2" >/dev/null 2>&1; then
      echo "ok: $1"
      return
    fi
    sleep 0.5
  done
  echo "FAILED: $1"
  exit 1
}

start
wait_for "the page opens" "curl -fsS $url/ | grep -q '<title>Ostler'"
wait_for "the service runs" "curl -fsS $url/api/services | grep -q '\"state\":\"running\"'"

echo "smoke test password" | ./ostler password
wait_for "the API is locked" "[ \$(curl -s -o /dev/null -w '%{http_code}' $url/api/services) = 401 ]"
wait_for "the password opens it" "curl -fsS -H 'Authorization: Bearer smoke test password' $url/api/services"

stop
grep -q hello "$HOME"/.config/ostler/history/logs/demo-*.jsonl
echo "ok: the log was saved"
start
wait_for "the service runs after a restart" "curl -fsS -H 'Authorization: Bearer smoke test password' $url/api/services | grep -q '\"state\":\"running\"'"

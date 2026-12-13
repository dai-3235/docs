#!/bin/sh
set -e
cd "$(dirname "$0")"
HEAP="${HEAP:-4g}"
exec java -Xms"$HEAP" -Xmx"$HEAP" -XX:+AlwaysPreTouch -XX:+UseZGC -Xlog:disable -Xlog:all=warning:stderr src/Main.java "${1:-all}"

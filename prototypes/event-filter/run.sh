#!/bin/sh
set -e
cd "$(dirname "$0")"
exec java -Xms4g -Xmx4g -XX:+AlwaysPreTouch -XX:+UseZGC -Xlog:disable -Xlog:all=warning:stderr src/Main.java "${1:-all}"

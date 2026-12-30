#!/bin/sh
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js is missing. Install version 22.13 or newer."; exit 1; }
exec node app/service.mjs "$@"

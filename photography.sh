#!/bin/bash
set -eu
cd "$(dirname "$0")"
exec node .viewer/photo/server.mjs "$@"

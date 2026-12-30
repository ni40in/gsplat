#!/bin/bash
# Finder does not always include Homebrew in PATH.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec ./photography.sh --open

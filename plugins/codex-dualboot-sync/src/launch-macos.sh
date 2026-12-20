#!/bin/sh
# The desktop app may lack the Homebrew or private Node directory in PATH.
set -eu
exec "${DUALBOOT_NODE:?Missing local Node path}" "$(dirname "$0")/mcp.mjs"

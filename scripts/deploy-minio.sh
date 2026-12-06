#!/usr/bin/env bash
set -euo pipefail

# Thin wrapper delegating to the cross-platform Node.js deployment script.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${SCRIPT_DIR}/deploy-minio.mjs" "$@"

#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
case "${1:-}" in
  "") docker compose down --remove-orphans ;;
  --purge-rehearsal) docker compose down --remove-orphans --volumes ;;
  *) printf 'Usage: %s [--purge-rehearsal]\n' "$0" >&2; exit 2 ;;
esac

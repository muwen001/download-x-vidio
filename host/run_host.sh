#!/usr/bin/env bash
# Thin executable wrapper so Chrome can launch the host on any Unix.
# The native-messaging manifest points at this file.
exec python3 "$(dirname "$0")/run_host.py" "$@"

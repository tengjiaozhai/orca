#!/usr/bin/env bash
set -uo pipefail
export ORCA_REPO="${ORCA_REPO:?set path to exact base checkout, without patch applied}"
export ORCA_MOBILE_DEPS="${ORCA_MOBILE_DEPS:-$ORCA_REPO/mobile}"
export ORCA_REACT_COMPILER=0
status=0
timeout 260 node render-proof.mjs before 2>&1 | tee before-browser.log || status=1
timeout 260 node render-proof.mjs after 2>&1 | tee after-browser.log || status=1
exit "$status"

#!/usr/bin/env bash
set -euo pipefail
export ORCA_REPO="${ORCA_REPO:?set path to exact base checkout, without patch applied}"
export ORCA_MOBILE_DEPS="${ORCA_MOBILE_DEPS:-$ORCA_REPO/mobile}"
# CI should install locked root and mobile dependencies in the checkout first.
# Playwright defaults to its installed headless shell, or set ORCA_BROWSER_EXECUTABLE to runner Chromium.
export ORCA_REACT_COMPILER=0
timeout 180 node render-proof.mjs before 2>&1 | tee before-browser.log
timeout 180 node render-proof.mjs after 2>&1 | tee after-browser.log

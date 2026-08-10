#!/usr/bin/env bash
#
# Guided credential setup for the personal finance skills.
#
#   ./scripts/setup-credentials.sh            # walk through everything missing
#   ./scripts/setup-credentials.sh --status   # just show what is stored
#   ./scripts/setup-credentials.sh --free     # skip the paid providers
#
# Walks the credential catalogue one at a time, showing what each unlocks and
# where to get it. Anything already stored is skipped. Press Enter at any
# prompt to skip that credential and move on — nothing is required, and each
# one only ever affects its own tools.
#
# Values are read with echo off, so they never appear on screen, never enter
# shell history, and are never visible in `ps`.
#
# This needs a real terminal for the hidden prompt. Run it in Terminal.app,
# not through an agent or a pipe.

set -uo pipefail

SERVICE="personal-finance-skills"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CATALOGUE="${REPO_ROOT}/scripts/credentials.json"

bold=$(tput bold 2>/dev/null || echo "")
dim=$(tput dim 2>/dev/null || echo "")
green=$(tput setaf 2 2>/dev/null || echo "")
yellow=$(tput setaf 3 2>/dev/null || echo "")
reset=$(tput sgr0 2>/dev/null || echo "")

SKIP_PAID=false
STATUS_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --free) SKIP_PAID=true ;;
    --status) STATUS_ONLY=true ;;
    --help|-h) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

if [[ ! -f "$CATALOGUE" ]]; then
  echo "Missing catalogue: $CATALOGUE" >&2
  exit 1
fi

# `security find-generic-password` exits non-zero when the item is absent, so
# its exit status is the presence check. -w prints the value; redirect it away,
# because the only thing wanted here is whether it exists.
is_stored() {
  security find-generic-password -s "$SERVICE" -a "$1" -w >/dev/null 2>&1
}

store() {
  security add-generic-password \
    -s "$SERVICE" -a "$1" -w "$2" -U \
    -T /usr/bin/security \
    -l "${SERVICE}: $1" 2>/dev/null
}

# One tab-separated record per credential, so bash can read fields without a
# JSON parser. python3 ships with macOS; jq does not.
read_catalogue() {
  python3 - "$CATALOGUE" <<'PY'
import json, sys
with open(sys.argv[1]) as fh:
    data = json.load(fh)
for c in data["credentials"]:
    print("\t".join([
        c["name"], c["provider"], c["extension"], str(c["unlocks"]),
        c["tools"], c["url"], c["note"], c["cost"],
        "1" if c.get("optional") else "0",
    ]))
PY
}

# ── Status ──────────────────────────────────────────────────────────

print_status() {
  echo
  echo "${bold}Stored credentials${reset}"
  echo
  local any_missing=false
  while IFS=$'\t' read -r name provider extension unlocks tools url note cost optional; do
    if is_stored "$name"; then
      printf "  ${green}stored ${reset} %-24s %s\n" "$name" "${dim}${provider}${reset}"
    else
      local tag="missing"
      [[ "$optional" == "1" ]] && tag="optional"
      printf "  ${yellow}%-7s${reset} %-24s %s\n" "$tag" "$name" "${dim}${provider} — unlocks ${unlocks} tool(s)${reset}"
      any_missing=true
    fi
  done < <(read_catalogue)
  echo
  if $any_missing && ! $STATUS_ONLY; then
    :
  elif $any_missing; then
    echo "${dim}Run without --status to fill in what is missing.${reset}"
    echo
  fi
}

print_status
$STATUS_ONLY && exit 0

# ── Guided entry ────────────────────────────────────────────────────

if [[ ! -t 0 ]]; then
  echo "${yellow}This needs a real terminal to read values without echoing them.${reset}" >&2
  echo "Open Terminal.app and run:  ${REPO_ROOT}/scripts/setup-credentials.sh" >&2
  exit 1
fi

echo "${bold}Setup${reset}"
echo "Press Enter at any prompt to skip that credential."
$SKIP_PAID && echo "${dim}Skipping paid providers (--free).${reset}"
echo

entered=0
skipped=0

while IFS=$'\t' read -r name provider extension unlocks tools url note cost optional <&3; do
  is_stored "$name" && continue
  if $SKIP_PAID && [[ "$cost" == "paid" ]]; then
    skipped=$((skipped + 1))
    continue
  fi

  echo "────────────────────────────────────────────────────────────"
  echo "${bold}${name}${reset}  ${dim}(${provider} — ${extension})${reset}"
  if [[ "$unlocks" != "0" ]]; then
    echo "  Unlocks ${unlocks} tool(s): ${tools}"
  else
    echo "  ${tools}"
  fi
  echo "  Get it: ${url}"
  echo "  ${dim}${note}  [${cost}]${reset}"
  echo

  # Read from the terminal explicitly, not from stdin.
  #
  # This loop is fed by the catalogue on descriptor 3 precisely so that stdin
  # stays the terminal, but /dev/tty is stated here as well because the failure
  # mode is silent and expensive: a `read` that consumes the loop's own input
  # stores the next catalogue line as the credential, reports "stored", and
  # leaves you debugging a key that was never typed.
  read -r -s -p "  Paste ${name} (or Enter to skip): " VALUE </dev/tty
  echo

  if [[ -z "$VALUE" ]]; then
    echo "  ${dim}skipped${reset}"
    echo
    skipped=$((skipped + 1))
    continue
  fi

  # No API credential contains a tab, a space, or a URL. Rejecting these is
  # cheap insurance against anything that is plainly not a key reaching the
  # Keychain and then being trusted as one.
  if [[ "$VALUE" == *$'\t'* || "$VALUE" == *" "* || "$VALUE" == *"http"* ]]; then
    echo "  ${yellow}that does not look like a credential (contains whitespace or a URL) — not stored${reset}" >&2
    echo
    skipped=$((skipped + 1))
    unset VALUE
    continue
  fi

  if store "$name" "$VALUE"; then
    echo "  ${green}stored${reset}"
    entered=$((entered + 1))
  else
    echo "  ${yellow}failed to store ${name}${reset}" >&2
  fi
  unset VALUE
  echo
done 3< <(read_catalogue)

echo "────────────────────────────────────────────────────────────"
echo "${bold}Done.${reset} ${entered} stored, ${skipped} skipped."
echo
echo "Next:"
echo "  1. Check they work:   node ${REPO_ROOT}/scripts/verify-credentials.mjs"
echo "  2. Restart Claude Code so the servers pick up the new credentials."
echo "     ${dim}Each server caches its config on first use, so a running one will not see them.${reset}"
echo

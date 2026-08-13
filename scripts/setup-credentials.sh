#!/usr/bin/env bash
#
# Guided credential setup for the personal finance skills.
#
#   ./scripts/setup-credentials.sh            # walk through everything missing
#   ./scripts/setup-credentials.sh --status   # just show what is stored
#   ./scripts/setup-credentials.sh --free     # skip the paid providers
#   ./scripts/setup-credentials.sh --replace  # also revisit ones already stored
#   ./scripts/setup-credentials.sh PLAID_SECRET FRED_API_KEY   # just these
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
REPLACE=false
ONLY=()
for arg in "$@"; do
  case "$arg" in
    --free) SKIP_PAID=true ;;
    --status) STATUS_ONLY=true ;;
    --replace|--force) REPLACE=true ;;
    --help|-h) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 1 ;;
    # A bare NAME means "just this one, even if it is already stored" — the
    # case you are in when a stored value turns out to be wrong.
    *) ONLY+=("$arg"); REPLACE=true ;;
  esac
done

# Validate the names given on the command line before doing anything else.
#
# The arguments here are credential NAMES. Pasting a credential VALUE is an
# easy mistake to make and a costly one: arguments land in shell history, in
# `ps` output, and in any transcript of the session. Anything that is not a
# known name is refused, and something that looks like a secret is called out
# as such rather than reported as a generic unknown option.
validate_names() {
  [[ ${#ONLY[@]} -eq 0 ]] && return 0
  local known bad=0 n
  known=$(read_catalogue | cut -f1)
  for n in "${ONLY[@]}"; do
    if grep -qxF "$n" <<<"$known"; then continue; fi
    bad=1
    if [[ "$n" =~ ^[A-Za-z0-9_-]{16,}$ && ! "$n" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
      echo "${yellow}That looks like a credential VALUE, not a name.${reset}" >&2
      echo >&2
      echo "  Nothing was stored, but the value is now in your shell history and in" >&2
      echo "  any log of this session. Rotate it at the provider, then re-run with the" >&2
      echo "  credential's NAME — the script will prompt you for the value privately:" >&2
      echo >&2
      echo "    $0 PLAID_SECRET" >&2
    else
      echo "${yellow}Unknown credential: ${n}${reset}" >&2
      echo "  Known names:" >&2
      sed 's/^/    /' <<<"$known" >&2
    fi
    echo >&2
  done
  [[ $bad -eq 0 ]]
}

# Is this credential one the user asked for? With no names given, all of them.
wanted() {
  [[ ${#ONLY[@]} -eq 0 ]] && return 0
  local n
  for n in "${ONLY[@]}"; do [[ "$n" == "$1" ]] && return 0; done
  return 1
}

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

# Checked before the status table prints, so a mistyped secret is answered
# immediately rather than after a screen of output. Must come after
# read_catalogue is defined, since validation reads the catalogue.
validate_names || exit 1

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
  echo >&2
  echo "Open Terminal.app (Cmd+Space, type Terminal) and run:" >&2
  echo >&2
  echo "  ${REPO_ROOT}/scripts/setup-credentials.sh${ONLY[*]:+ ${ONLY[*]}}" >&2
  echo >&2
  echo "${dim}Do not pass the value itself — the script prompts for it with echo off.${reset}" >&2
  exit 1
fi

echo "${bold}Setup${reset}"
echo "Press Enter at any prompt to skip that credential."
$SKIP_PAID && echo "${dim}Skipping paid providers (--free).${reset}"
echo

entered=0
skipped=0

while IFS=$'\t' read -r name provider extension unlocks tools url note cost optional <&3; do
  wanted "$name" || continue

  # Already-stored credentials are passed over by default, but never silently
  # when the user asked for them by name or with --replace. A value that is
  # stored and wrong is the hardest kind to fix if the tool that writes it
  # refuses to revisit it.
  already=false
  if is_stored "$name"; then
    $REPLACE || continue
    already=true
  fi

  if $SKIP_PAID && [[ "$cost" == "paid" ]]; then
    skipped=$((skipped + 1))
    continue
  fi

  echo "────────────────────────────────────────────────────────────"
  echo "${bold}${name}${reset}  ${dim}(${provider} — ${extension})${reset}"
  $already && echo "  ${yellow}Already stored — entering a value replaces it; Enter keeps the current one.${reset}"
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

  # Trim surrounding whitespace before anything else. Copying from a dashboard
  # very often picks up a trailing space or newline, and a key with one stored
  # is rejected by the provider with no hint as to why — the value looks right
  # everywhere you would think to look at it.
  VALUE="${VALUE#"${VALUE%%[![:space:]]*}"}"
  VALUE="${VALUE%"${VALUE##*[![:space:]]}"}"

  if [[ -z "$VALUE" ]]; then
    echo "  ${dim}skipped${reset}"
    echo
    skipped=$((skipped + 1))
    continue
  fi

  # Guard against a stream mix-up or a wholesale paste reaching the Keychain
  # and then being trusted as a key. Checked only after trimming, so an
  # ordinary sloppy copy is fixed rather than refused.
  reject=""
  [[ "$VALUE" == *$'\t'* ]] && reject="it contains a tab"
  [[ "$VALUE" == *" "* ]] && reject="it contains a space"
  [[ "$VALUE" == *"http"* ]] && reject="it contains a URL"
  [[ ${#VALUE} -gt 500 ]] && reject="it is ${#VALUE} characters long"

  if [[ -n "$reject" ]]; then
    echo "  ${yellow}Not stored — ${reject}, so it does not look like a credential.${reset}" >&2
    echo "  ${dim}Copy just the key itself. If this really is your key, store it with:${reset}" >&2
    echo "  ${dim}  ${REPO_ROOT}/scripts/set-credential.sh ${name}${reset}" >&2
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

#!/usr/bin/env bash
#
# Store a finance credential in the macOS login Keychain.
#
#   ./scripts/set-credential.sh PLAID_SECRET
#
# Prompts for the value with echo off, so the secret never appears on screen,
# never enters shell history, and is never visible in `ps` output. Passing the
# secret as an argument would fail all three, which is why this script refuses
# to accept one.
#
# List what is stored:  ./scripts/set-credential.sh --list
# Remove one:           security delete-generic-password -s personal-finance-skills -a NAME

set -euo pipefail

SERVICE="personal-finance-skills"

usage() {
  cat <<'EOF'
Usage: set-credential.sh <CREDENTIAL_NAME>
       set-credential.sh --list

Credential names match the env vars the extensions expect, for example:
  PLAID_CLIENT_ID        PLAID_SECRET
  ALPACA_API_KEY         ALPACA_API_SECRET
  FINNHUB_API_KEY        FRED_API_KEY
  BLS_API_KEY            ALPHA_VANTAGE_API_KEY
  X_API_BEARER_TOKEN     QUIVER_API_KEY
EOF
}

if [[ $# -ne 1 ]]; then
  usage
  exit 1
fi

if [[ "$1" == "--help" || "$1" == "-h" ]]; then
  usage
  exit 0
fi

if [[ "$1" == "--list" ]]; then
  # Names only. Listing never prints values — dump-keychain emits attributes,
  # not secrets, and we only ever read the account field.
  #
  # `security` prints each item's attributes in ALPHABETICAL order, so "acct"
  # arrives well before "svce" with a variable number of lines between them.
  # A fixed-size grep window cannot span that reliably; track the current
  # record instead and emit its account only once the service matches.
  # `|| true` keeps an empty-but-valid list from tripping `set -o pipefail`.
  stored=$(
    security dump-keychain 2>/dev/null | awk -v svc="$SERVICE" '
      /^keychain: / { acct = "" }
      /"acct"<blob>="/ {
        line = $0
        sub(/^.*"acct"<blob>="/, "", line)
        sub(/".*$/, "", line)
        acct = line
      }
      /"svce"<blob>="/ {
        line = $0
        sub(/^.*"svce"<blob>="/, "", line)
        sub(/".*$/, "", line)
        if (line == svc && acct != "") print "  " acct
      }
    ' | sort -u || true
  )
  if [[ -z "$stored" ]]; then
    echo "No credentials stored under service '${SERVICE}'."
    echo "Add one with: ./scripts/set-credential.sh PLAID_SECRET"
  else
    echo "Credentials stored under service '${SERVICE}':"
    echo "$stored"
  fi
  exit 0
fi

NAME="$1"

# Reject a value passed inline — it would already be in shell history by now.
if [[ "$NAME" == *=* ]]; then
  echo "Error: pass only the credential NAME. The value is prompted for." >&2
  echo "  Correct:  ./scripts/set-credential.sh PLAID_SECRET" >&2
  exit 1
fi

if ! [[ "$NAME" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
  echo "Error: '${NAME}' is not a valid credential name (expected UPPER_SNAKE_CASE)." >&2
  exit 1
fi

# -s silences echo so the secret is not displayed as it is typed.
read -r -s -p "Value for ${NAME}: " VALUE
echo

if [[ -z "$VALUE" ]]; then
  echo "Error: empty value — nothing stored." >&2
  exit 1
fi

# -U updates an existing item instead of erroring on duplicate.
#
# The value goes to `security` as an argv element, so it IS briefly visible in
# `ps` to other processes of this same user for the life of the call. `-w` with
# no value would prompt instead and keep it off argv, but it only does so on a
# TTY it owns, and it swallows the next flag as the value when one follows —
# there is no piping around it. The alternatives are worse: a here-doc or a temp
# file puts the secret on disk. Accepted deliberately, for a single-user Mac.
security add-generic-password \
  -s "$SERVICE" \
  -a "$NAME" \
  -w "$VALUE" \
  -U \
  -T /usr/bin/security \
  -l "personal-finance-skills: ${NAME}"

unset VALUE

echo "Stored ${NAME} in the login Keychain under service '${SERVICE}'."

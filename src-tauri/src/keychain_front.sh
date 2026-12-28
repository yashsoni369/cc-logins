#!/bin/sh
# Written by CC Logins, and in front of the real `security` only for chats it
# started. Claude Code names its Keychain entry after its folder, which here is
# the folder's pointer. This puts in the name of the account it points at, and
# hands over. No login is read, kept or copied here.
short() { printf %s "$1" | /usr/bin/shasum -a 256 | cut -c1-8; }
real=/usr/bin/security
to="$(readlink "${CLAUDE_CONFIG_DIR:-}")" || exec "$real" "$@"
from="-$(short "$CLAUDE_CONFIG_DIR")"
if [ "$to" = "$HOME/.claude" ]; then to=""; else to="-$(short "$to")"; fi
if [ "${1:-}" = -i ]; then
  # Not a pipe's exit code but the tool's own.
  sed "s/\(Claude Code[-a-z]*\)$from/\1$to/g" | "$real" "$@"
  exit $?
fi
count=$#
while [ "$count" -gt 0 ]; do
  case "$1" in "Claude Code"*"$from") set -- "$@" "${1%"$from"}$to" ;; *) set -- "$@" "$1" ;; esac
  shift
  count=$((count - 1))
done
exec "$real" "$@"

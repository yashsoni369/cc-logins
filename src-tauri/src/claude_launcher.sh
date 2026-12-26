# Written by CC Logins. Starts Claude Code with the account linked to this folder.
function claude {
  local list=@LIST@ here main folder home name place
  if [ -n "${CLAUDE_CONFIG_DIR:-}" ] || [ ! -s "$list" ]; then
    command claude "$@"
    return
  fi
  here="$(pwd -P)"
  # A git worktree counts as its main folder.
  main="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
  case "$main" in */.git) main="${main%/.git}" ;; *) main="" ;; esac
  if [ "$(uname)" = Darwin ]; then
    here="$(printf %s "$here" | LC_ALL=C tr A-Z a-z)"
    main="$(printf %s "$main" | LC_ALL=C tr A-Z a-z)"
  fi
  for place in "$here" "$main"; do
    [ -n "$place" ] || continue
    while IFS="$(printf '\t')" read -r folder home name; do
      case "$place/" in "$folder"/*) ;; *) continue ;; esac
      if [ ! -d "$home" ]; then
        echo "CC Logins: this folder is linked to $name, but that sign-in is missing. Open CC Logins." >&2
        return 1
      fi
      [ ! -t 2 ] || echo "CC Logins: using $name in this folder" >&2
      env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN \
        CLAUDE_CONFIG_DIR="$home" claude "$@" <&3 3<&-
      return
    done 3<&0 < "$list"
  done
  command claude "$@"
}

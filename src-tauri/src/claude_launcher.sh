# Written by CC Logins. Starts Claude Code with the account linked to this folder.

# An alias wins over a function. One that names another claude, such as
# ~/.claude/local/claude, is kept as that claude plus its options.
__cc_logins_alias="$(alias claude 2>/dev/null)"
__cc_logins_alias="${__cc_logins_alias#alias }"
if [ -n "$__cc_logins_alias" ]; then
  eval "__cc_logins_alias=${__cc_logins_alias#claude=}"
  case "${__cc_logins_alias%% *}" in
    claude) ;;
    */claude)
      __cc_logins_bin="${__cc_logins_alias%% *}"
      case "$__cc_logins_bin" in "~/"*) __cc_logins_bin="$HOME/${__cc_logins_bin#??}" ;; esac
      alias claude="claude${__cc_logins_alias#"${__cc_logins_alias%% *}"}"
      ;;
    *) [ ! -s @LIST@ ] || echo "CC Logins: your claude alias skips linked folders. Rename it to use them." >&2 ;;
  esac
fi
unset __cc_logins_alias

function claude {
  local list=@LIST@ here main folder home name place
  if [ -n "${CLAUDE_CONFIG_DIR:-}" ] || [ ! -s "$list" ]; then
    command "${__cc_logins_bin:-claude}" "$@"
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
      if [ ! -e "$home/.cc-logins-home" ]; then
        echo "CC Logins: this folder is linked to $name, but that sign-in is missing. Open CC Logins." >&2
        return 1
      fi
      [ ! -t 2 ] || echo "CC Logins: using $name in this folder" >&2
      env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN \
        CLAUDE_CONFIG_DIR="$home" "${__cc_logins_bin:-claude}" "$@" <&3 3<&-
      return
    done 3<&0 < "$list"
  done
  command "${__cc_logins_bin:-claude}" "$@"
}

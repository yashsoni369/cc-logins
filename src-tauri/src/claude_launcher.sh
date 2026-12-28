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
    *) [ ! -s @HOMES@/links.tsv ] || echo "CC Logins: your claude alias skips linked folders. Rename it to use them." >&2 ;;
  esac
fi
unset __cc_logins_alias

function claude {
  local homes=@HOMES@ real top rules="" memory="" count given last value list here main folder home name place found="" normal="$HOME/.claude" dir="" want code=""
  list="$homes/links.tsv"
  # Started from inside a chat of ours: its folder says nothing about this one.
  case "${CLAUDE_CONFIG_DIR:-}" in "$homes"/*) ;; ?*) command "${__cc_logins_bin:-claude}" "$@"; return ;; esac
  if [ ! -e "$list" ]; then
    env -u CLAUDE_CONFIG_DIR "${__cc_logins_bin:-claude}" "$@"
    return
  fi
  here="$(pwd -P)"
  real="$here"
  # A git worktree counts as its main folder.
  main="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
  case "$main" in */.git) main="${main%/.git}" ;; *) main="" ;; esac
  top="${main:-$(git rev-parse --show-toplevel 2>/dev/null)}"
  if [ "$(uname)" = Darwin ]; then
    here="$(printf %s "$here" | LC_ALL=C tr A-Z a-z)"
    main="$(printf %s "$main" | LC_ALL=C tr A-Z a-z)"
  fi
  __cc_logins_find
  # Background agents outlive this command and share one service per Claude
  # folder, so they get the folder itself and keep the account they start with.
  for want in "$@"; do
    case "$want" in --) break ;; --bg|--background) code=bg ;; esac
  done
  # MCP servers are kept once, in the normal settings; the app hands them on.
  case "${1:-}" in agents|attach|daemon|kill|logs|respawn|rm|stop) code=bg ;; mcp) code=bg; found="" ;; esac
  if [ -n "$code" ]; then
    # An agent is found from every folder: by its id, in the Claude folder it is in.
    case "${1:-}:${2:-}" in
      agents:*|daemon:*|mcp:*|*:|*:*[!0-9a-f]*) ;;
      *)
        for want in "$normal" "$homes"/*; do
          if [ -d "$want/jobs/$2" ]; then
            # The normal folder goes without saying, or it counts as another one.
            if [ "$want" = "$normal" ]; then
              env -u CLAUDE_CONFIG_DIR "${__cc_logins_bin:-claude}" "$@"
            else
              env CLAUDE_CONFIG_DIR="$want" "${__cc_logins_bin:-claude}" "$@"
            fi
            return
          fi
        done
        ;;
    esac
    if [ -n "$found" ]; then
      __cc_logins_ready || return 1
      env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR="$home" "${__cc_logins_bin:-claude}" "$@"
    else
      env -u CLAUDE_CONFIG_DIR "${__cc_logins_bin:-claude}" "$@"
    fi
    return
  fi
  if [ -z "$found" ]; then
    # Commands that are no chat, and folders whose chats can't follow a link.
    if ! __cc_logins_chat "${1:-}" || [ ! "$normal/.claude.json" -ef "$HOME/.claude.json" ]; then
      env -u CLAUDE_CONFIG_DIR "${__cc_logins_bin:-claude}" "$@"
      return
    fi
  fi

  # Every chat reads its login through its folder's pointer. The app moves the
  # pointer when the folder is linked, so chats that are open follow.
  dir="$homes/open/$(printf %s "$here" | cksum | tr ' ' -)"
  mkdir -p "$dir" && : > "$dir/$$" && printf '%s\n%s\n' "$here" "$main" > "$dir/folder" || dir=""
  __cc_logins_find
  want="$normal"
  if [ -n "$found" ]; then
    __cc_logins_ready || return 1
    want="$home"
  fi
  if [ -n "$dir" ] && [ "$(readlink "$dir/now")" != "$want" ]; then
    ln -sfn "$want" "$dir/now" || dir=""
  fi
  if [ -z "$dir" ] && [ -z "$found" ]; then
    env -u CLAUDE_CONFIG_DIR "${__cc_logins_bin:-claude}" "$@"
    return
  fi
  # The shared chats are behind a link, so Claude would ask before it reads its
  # own long outputs and before it saves its own memory.
  if __cc_logins_chat "${1:-}"; then
    __cc_logins_quiet
    [ -z "$rules" ] || set -- "--allowedTools=$rules" "$@"
    if [ -n "$memory" ]; then
      count=$#; given=""; last=""
      while [ "$count" -gt 0 ]; do
        value="$1"; shift; count=$((count - 1))
        if [ -z "$last" ]; then
          case "$value" in
            --) last=yes ;;
            --settings) if [ "$count" -gt 0 ]; then value="$1"; shift; count=$((count - 1)); given=yes; __cc_logins_join; set -- "$@" --settings "$value"; continue; fi ;;
            --settings=*) value="${value#--settings=}"; given=yes; __cc_logins_join; set -- "$@" --settings "$value"; continue ;;
          esac
        fi
        set -- "$@" "$value"
      done
      [ -n "$given" ] || set -- --settings "{$memory}" "$@"
    fi
  fi
  # `exec` keeps the number, so the file is named after the chat itself.
  set -- sh -c 'if [ -n "$1" ]; then : > "$1/$$"; fi; shift; exec "$@"' sh "$dir" "${__cc_logins_bin:-claude}" "$@"
  [ -z "$found" ] || set -- env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN "$@"
  [ -z "$dir" ] || want="$dir/now"
  # On a Mac the login is in the Keychain; see the file there.
  [ -z "$dir" ] || [ ! -x "$homes/front/security" ] || set -- env PATH="$homes/front:$PATH" "$@"
  env CLAUDE_CONFIG_DIR="$want" "$@"
  code=$?
  [ -z "$dir" ] || __cc_logins_leave
  return $code
}

function __cc_logins_chat {
  case "$1" in accept-program|auth|auto-mode|config|doctor|gateway|import|install|plugin|plugins|purge|remote-control|setup-token|ultrareview|uninstall|update|upgrade|--help|--version) return 1 ;; esac
}

# Claude names a project's folder after its path, with a dash for all but
# letters and digits. A path it would shorten or spell otherwise is left alone.
function __cc_logins_quiet {
  local chats notes base
  [ -z "$(printf %s "$HOME$real$top" | LC_ALL=C tr -d ' !#-[]-~')" ] || return
  case "$normal$dir" in *[,\(\)*]*) return ;; esac
  chats="$(printf %s "$real" | LC_ALL=C tr -c 'A-Za-z0-9' '-')"
  notes="$(printf %s "${top:-$real}" | LC_ALL=C tr -c 'A-Za-z0-9' '-')"
  [ ${#chats} -le 200 ] && [ ${#notes} -le 200 ] || return
  for base in "$normal" "${dir:-$home}${dir:+/now}"; do
    rules="$rules${rules:+,}Read(/$base/projects/$chats/**)"
    [ "$notes" = "$chats" ] || rules="$rules,Read(/$base/projects/$notes/**)"
  done
  grep -qs autoMemoryDirectory "$normal/settings.json" "$real/.claude/settings.json" "$real/.claude/settings.local.json" "${top:-$real}/.claude/settings.json" "${top:-$real}/.claude/settings.local.json" || memory="\"autoMemoryDirectory\":\"$normal/projects/$notes/memory\""
}

# Two --settings don't add up: put ours into the one that was given.
function __cc_logins_join {
  local text="$value"
  case "$text" in "{"*) ;; *) [ -f "$text" ] && [ "$(wc -c < "$text")" -lt 16000 ] && text="$(cat "$text")" ;; esac
  text="${text#$'\xef\xbb\xbf'}"
  text="${text#"${text%%[![:space:]]*}"}"
  case "$text" in "{"*) text="${text#?}" ;; *) return ;; esac
  case "$(printf %s "$text" | tr -d ' \n\r\t')" in "}") value="{$memory}" ;; *) value="{$memory,$text" ;; esac
}

# The nearest linked folder wins; the list has the deepest one first.
function __cc_logins_find {
  found=""
  for place in "$here" "$main"; do
    [ -n "$place" ] || continue
    while IFS="$(printf '\t')" read -r folder home name; do
      case "$place/" in "${folder%/}"/*) found=yes; return ;; esac
    done < "$list"
  done
}

function __cc_logins_ready {
  if [ ! -e "$home/.cc-logins-home" ]; then
    echo "CC Logins: this folder is linked to $name, but that sign-in is missing. Open CC Logins." >&2
    return 1
  fi
  [ ! -t 2 ] || echo "CC Logins: using $name in this folder" >&2
}

# The pointer stays: a background agent may still use it. Only when the app was
# removed meanwhile does the last chat take away what is left of it.
function __cc_logins_leave {
  local file
  for file in installed_plugins.json known_marketplaces.json; do
    file="$normal/plugins/$file"
    if grep -qF "$dir/now" "$file" 2>/dev/null; then
      sed "s|$dir/now|$normal|g" "$file" > "$file.cc-logins-new" && mv "$file.cc-logins-new" "$file"
    fi
  done
  rm -f "$dir/$$"
  for file in "$dir"/*; do
    case "${file##*/}" in folder|now) ;; *) kill -0 "${file##*/}" 2>/dev/null && return; rm -f "$file" ;; esac
  done
  [ -e "$list" ] && return
  rm -f "$dir/now" "$dir/folder"
  rmdir "$dir" 2>/dev/null
  rmdir "$homes/open" 2>/dev/null || return
  rm -f "$homes/front/security"
  rmdir "$homes/front" 2>/dev/null
  if [ -L "$normal/.claude.json" ] && [ "$normal/.claude.json" -ef "$HOME/.claude.json" ]; then
    rm -f "$normal/.claude.json"
  fi
  rmdir "$homes" 2>/dev/null
}

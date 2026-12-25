# POSIX sh, GNU/BSD or BusyBox stat. No installation, scratch files, Git or
# project code. All user paths are read as data, never evaluated as shell.
export LC_ALL=C PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset CDPATH
cd / || exit 1
depth=$1 maxDirs=$2 maxEntries=$3 maxRows=$4 markers=$5 ignore=$6 seconds=$7
visited=0 entries=0 skipped=0 found=0 truncated=0
if stat -c '%d:%i' / >/dev/null 2>&1; then
  identity() { stat -c '%d:%i' "$1" 2>/dev/null; }
elif stat -f '%d:%i' / >/dev/null 2>&1; then
  identity() { stat -f '%d:%i' "$1" 2>/dev/null; }
else
  printf 'runtime'
  exit
fi
start=$(date +%s) || exit 1
IFS= read -r count || exit 1
hidden=''
while [ "$count" -gt 0 ]; do
  IFS= read -r item || exit 1
  hidden="$hidden
$item"
  count=$((count-1))
done
lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}
private() {
  case "$1/" in
    */.git/*|*/.hg/*|*/.svn/*|*/.ssh/*|*/.aws/*|*/.kube/*|*/.gnupg/*|*/.keychains/*|*/library/keychains/*|*/.super-pokemon/*|*/.super-pokemon-work/*) return 0 ;;
  esac
  case "$1/" in
    */.codex/worktrees/*|*/.dsh/worktrees/*|*/.claude/worktrees/*|*/.pi/worktrees/*|*/.zcode/worktrees/*) return 1 ;;
    */.codex/*|*/.dsh/*|*/.claude/*|*/.pi/*|*/.zcode/*) return 0 ;;
  esac
  return 1
}
protected() {
  old=$IFS
  IFS='
'
  set -f
  blocked=1
  for prefix in $hidden; do
    case "$1/" in "$prefix/"*) blocked=0;break ;; esac
  done
  set +f
  IFS=$old
  return "$blocked"
}
allowed() {
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1/" in *[[:cntrl:]]*|*//*|*/../*|*/./*) return 1 ;; esac
  case "$1" in
    /|/home|/Users|/Volumes|/System|/Library|/private|/private/tmp|/private/var|/tmp|/var|/etc|/dev|/dev/*|/proc|/proc/*|/sys|/sys/*|/usr|/root|/bin|/sbin) return 1 ;;
  esac
  case "$HOME/" in "$1/"*) return 1 ;; esac
  if [ "$depth" -eq 0 ] || [ "$visited" -eq 1 ]; then
    normalized=$(lower "$1") || return 1
    private "$normalized" && return 1
  fi
  ! protected "$1"
}
inspect() {
  reason='' info='' tags=''
  if ! allowed "$1"; then reason=scope;return; fi
  if [ -L "$1" ]; then reason=outside;return; fi
  if [ ! -d "$1" ]; then reason=missing;return; fi
  if [ ! -r "$1" ] || [ ! -x "$1" ]; then reason=inaccessible;return; fi
  # Check all ancestors and preserve the identity even for an empty folder.
  if [ "$(cd -P "$1" 2>/dev/null && printf '%s.' "$PWD")" != "$1." ]; then reason=outside;return; fi
  info=$(identity "$1") || { reason=inaccessible;return; }
  if [ -n "$device" ] && [ "${info%%:*}" != "$device" ]; then reason=outside;return; fi
  for marker in $markers; do
    [ ! -L "$1/$marker" ] || continue
    if [ -f "$1/$marker" ]; then
      if [ "$marker" = .git ]; then tags="$tags gitFile"; else tags="$tags $marker"; fi
    elif [ "$marker" = .git ] && [ -d "$1/.git" ]; then tags="$tags .git"; fi
  done
}
emit() {
  printf '%s\000%s\000%s\000%s\000' "$1" "$info" "$reason" "$tags" || exit 1
  found=$((found+1))
}
# Function arguments are local to each recursive call. Do not rely on
# non-POSIX 'local' or parsing the output of find/ls for filenames.
visit() {
  visited=$((visited+1))
  inspect "$1"
  if [ -n "$reason" ]; then
    skipped=$((skipped+1))
    if [ "$2" -eq 0 ]; then issue=$reason; fi
    return
  fi
  if [ "$2" -eq 0 ]; then device=${info%%:*}; fi
  if [ -n "$tags" ]; then emit "$1"; fi
  [ "$2" -lt "$depth" ] || return
  for child in "$1"/*; do
    if [ "$entries" -ge "$maxEntries" ] || [ "$visited" -ge "$maxDirs" ] || [ "$found" -ge "$maxRows" ]; then
      truncated=1;return
    fi
    entries=$((entries+1))
    if [ $((entries%64)) -eq 0 ] && [ "$(date +%s)" -ge $((start+seconds)) ]; then
      truncated=1;issue=timeout;return
    fi
    [ ! -L "$child" ] && [ -d "$child" ] || continue
    name=${child##*/}
    case "$name" in *[A-Z]*) name=$(lower "$name") || continue ;; esac
    case " $ignore " in *" $name "*) continue ;; esac
    visit "$child" $(($2+1))
    [ "$truncated" -eq 0 ] || return
  done
}
device='' issue=''
case "$HOME" in /*) ;; *) HOME= ;; esac
printf 'spm1\000%s\000' "$HOME"
while IFS= read -r root; do
  case "$root" in
    \~/*)
      if [ -z "$HOME" ] || [ "$HOME" = / ]; then issue=scope;break; fi
      root="$HOME/${root#??}" ;;
  esac
  if [ "$depth" -gt 0 ]; then
    normalized=$(lower "$root") || exit 1
    case "$normalized/" in */.*/*|*/node_modules/*|*/bower_components/*|*/vendor/*|*/__pycache__/*) issue=scope;break ;; esac
    case " $ignore " in *" ${normalized##*/} "*) issue=scope;break ;; esac
    visit "$root" 0
    break
  fi
  visited=$((visited+1))
  inspect "$root"
  emit "$root"
done
printf 'done\000%s\000%s\000%s\000%s\000' "$visited" "$skipped" "$truncated" "$issue"

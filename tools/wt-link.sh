#!/bin/sh
# Prepare a worktree under .worktrees/ without `bun install`: link the main checkout's .local (test logins, ffmpeg,
# check locks) and copy its dependencies. Reflink copies (btrfs, no extra disk) so Docker builds that mount only the
# worktree still see them; workspace links stay relative, so `@catodi/*` resolves to the worktree's packages, not
# main's.
# Usage (from anywhere): git worktree add .worktrees/<branch> -b <branch> && sh tools/wt-link.sh .worktrees/<branch>
set -eu
[ $# -eq 1 ] || { echo "usage: sh tools/wt-link.sh .worktrees/<branch>" >&2; exit 2; }
# main is the checkout that owns the git dir, so running a worktree's own copy never links the worktree to itself.
wt=$(cd "$1" && pwd); main=$(cd "$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
cd "$main"
[ -e "$wt/.local" ] || ln -s "$main/.local" "$wt/.local"
[ -L "$wt/node_modules" ] && rm "$wt/node_modules"
[ -e "$wt/node_modules" ] || cp -a --reflink=always "$main/node_modules" "$wt/node_modules"
# Workspace node_modules only: never the root one, other worktrees, local data or build output.
find . \( -path ./node_modules -o -path ./.git -o -path ./.worktrees -o -path ./.local -o -path ./.artifacts \) -prune \
  -o -name node_modules -not -path '*/dist/*' -prune -print |
while read -r d; do
  [ -d "$wt/$(dirname "$d")" ] || continue
  rm -rf "${wt:?}/$d"; cp -a --reflink=always "$d" "$wt/$d"
done

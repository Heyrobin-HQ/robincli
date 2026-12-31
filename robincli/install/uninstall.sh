#!/bin/sh
# Removes RobinCLI from macOS or Linux:
#
#   curl -fsSL __BASE__/uninstall.sh | sh
#
# It removes the program's folder, the two commands and the line the installer added to your shell's file. Your settings
# in ~/.robincode stay. It does not sign you out: `heyrobin` may use the same sign-in, and nothing can tell for sure
# whether it is still here. So a person who is signed in is told how to.
# scripts/pack.mjs writes this file; the template is robincli/install/uninstall.sh.
set -eu

main() {
  [ -n "${HOME:-}" ] || { echo "HOME is not set." >&2; exit 1; }
  dir="${ROBINCODE_INSTALL_DIR:-$HOME/.local/share/robincode}"
  bin="${ROBINCODE_BIN_DIR:-$(cat "$dir/current.bin" 2>/dev/null || echo "$HOME/.local/bin")}"
  if [ ! -f "$dir/current" ] || [ ! -d "$dir/versions" ]; then
    echo "RobinCLI is not installed in $dir."
    return
  fi
  dir=$(CDPATH= cd -- "$dir" && pwd -P)
  for name in robin robincode; do
    if [ "$(readlink "$bin/$name" || true)" = "$dir/robin" ]; then rm -f "${bin:?}/${name:?}"; fi
  done
  # Only what is ours: a folder that was picked may hold other things. `current` last, so that a second run finds it.
  # By their whole names: `next*` would also be somebody's `nextcloud`.
  rm -rf "${dir:?}/versions" "${dir:?}"/.download-[0-9]* "${dir:?}"/part-*-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*-[0-9]*
  for name in next previous current; do
    rm -f "${dir:?}/$name".[0-9]* "${dir:?}/$name".tmp[0-9]*
  done
  rm -f "${dir:?}/next" "${dir:?}/previous" "${dir:?}/robin" "${dir:?}/current.bin"
  rm -f "${dir:?}/current"
  rmdir "$dir" 2>/dev/null || true
  fish="${XDG_CONFIG_HOME:-${HOME:?}/.config}/fish/conf.d/robincode.fish"
  for rc in "${ZDOTDIR:-$HOME}/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile" "$fish"; do
    if grep -q ' # RobinCode$' "$rc" 2>/dev/null; then
      # Byte by byte: grep takes a file with one odd byte for binary and stops there. Written back into the same file.
      LC_ALL=C sed '/ # RobinCode$/d' "$rc" >"$rc.robincode$$" && cat "$rc.robincode$$" >"$rc"
      rm -f "$rc.robincode$$"
      if [ "$rc" = "$fish" ] && ! LC_ALL=C grep -q '[^[:space:]]' "$rc"; then rm -f "$rc"; fi
    fi
  done
  echo "RobinCLI is removed. Your settings are still in ~/.robincode."
  if [ -f "$HOME/.robincode/account.json" ]; then
    echo 'You are still signed in on this computer: `robin logout` signs out, so run it before uninstalling, or after installing again.'
  fi
}

main

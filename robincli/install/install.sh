#!/bin/sh
# Installs RobinCLI __VERSION__ on Linux:
#
#   curl -fsSL __BASE__.sh | sh
#
# It downloads one file for this machine from __BASE__, checks it against the SHA-256 written below, puts RobinCLI in
# ~/.local/share/robincode and `robin` in ~/.local/bin. No sudo, no Node needed. ROBINCODE_INSTALL_DIR and
# ROBINCODE_BIN_DIR pick other folders; ROBINCODE_NO_MODIFY_PATH=1 leaves your shell's files alone.
# Everything runs from the last line, so a download cut short runs nothing.
# scripts/pack.mjs writes this file; the template is robincli/install/install.sh.
set -eu

fail() {
  echo "$*" >&2
  exit 1
}

main() {
  version='__VERSION__'
  base='__BASE__'

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "RobinCLI has no file for $(uname -s)." ;;
  esac
  # Macs get it from npm. This line has not been tried on one: take the next out, and pack.mjs's, when it has.
  [ "$os" != darwin ] || fail "On a Mac, install RobinCLI with npm: npm install -g --allow-scripts=heyrobin heyrobin"
  case "$(uname -m)" in
    x86_64 | amd64) cpu=x64 ;;
    arm64 | aarch64) cpu=arm64 ;;
    *) fail "RobinCLI has no file for $(uname -m)." ;;
  esac
  # A shell under Rosetta says x86_64 on an Apple silicon Mac; the native file is the one to install.
  if [ "$os-$cpu" = darwin-x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then cpu=arm64; fi
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then fail "RobinCLI does not run on musl systems such as Alpine yet."; fi

  case "$os-$cpu" in
__FILES__
    *) fail "RobinCLI $version has no file for $os-$cpu." ;;
  esac

  [ -n "${HOME:-}" ] || fail "HOME is not set."
  # Under sudo it would be root's RobinCLI, which the person's own terminal does not find.
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then fail "Run this without sudo."; fi
  dir="${ROBINCODE_INSTALL_DIR:-$HOME/.local/share/robincode}"
  bin="${ROBINCODE_BIN_DIR:-$HOME/.local/bin}"
  mkdir -p "$dir/versions" "$bin"
  dir=$(CDPATH= cd -- "$dir" && pwd -P)
  # In full: it goes on the PATH.
  bin=$(CDPATH= cd -- "$bin" && pwd)
  # Another program that is called robin stays as it is, and this one is then opened as robincode.
  taken=
  if [ -e "$bin/robin" ] && [ "$(readlink "$bin/robin" || true)" != "$dir/robin" ]; then taken=1; fi
  other=$(readlink "$bin/robincode" || true)
  if [ -e "$bin/robincode" ] && [ "$other" != "$dir/robin" ]; then
    case $other in
      */node_modules/robincode/* | */node_modules/heyrobin/*) fail "RobinCLI from npm is installed here already. Remove it first: npm uninstall -g heyrobin" ;;
      */robin)
        there=${other%/robin}
        if [ -f "$there/current" ] && [ -d "$there/versions" ]; then
          fail "RobinCLI is already installed in $there. To move it, remove that one first: curl -fsSL $base/uninstall.sh | ROBINCODE_INSTALL_DIR=$there ROBINCODE_BIN_DIR=$bin sh"
        fi
        ;;
    esac
    fail "There is already another robincode at $bin/robincode. Move it away and run this again."
  fi

  work="$dir/.download-$$"
  mkdir -p "$work"
  trap 'rm -rf "${work:?}"' EXIT
  trap 'exit 1' INT TERM

  # The file comes from this address itself: a redirect is not followed.
  echo "Downloading RobinCLI $version ($((size / 1048576)) MB)..."
  if command -v curl >/dev/null 2>&1; then
    curl -f --progress-bar -o "$work/$file" "$base/$version/$file" || fail "The download did not finish. Nothing was installed."
  elif command -v wget >/dev/null 2>&1; then
    # -nv and not -q: its own words about what went wrong stay.
    wget -nv --max-redirect=0 -O "$work/$file" "$base/$version/$file" || fail "The download did not finish. Nothing was installed."
  else
    fail "Neither curl nor wget is here to download with."
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$work/$file" | cut -d ' ' -f 1)"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$work/$file" | cut -d ' ' -f 1)"
  else
    fail "Neither sha256sum nor shasum is here, so the download can't be checked."
  fi
  [ "$actual" = "$sum" ] || fail "The download doesn't match the SHA-256 in this script, so nothing was installed."

  tar -xzf "$work/$file" -C "$work" || fail "The download could not be unpacked. Nothing was installed."
  # Asked before anything is switched: on a system too old for it, the version that works stays.
  [ "$("$work/robincode/node" "$work/robincode/cli.js" --selfcheck 2>/dev/null)" = "$version" ] ||
    fail "RobinCLI can't run here: it needs glibc 2.28 or newer, and a folder that programs may run from. Nothing was changed."
  own="$dir/versions/$version"
  # A window that runs the same version keeps its files under the other name; RobinCLI removes it later.
  if [ -e "$own" ]; then mv "$own" "$own.old-$$"; fi
  if ! mv "$work/robincode" "$own"; then
    # `current` may name this folder: it goes back.
    [ ! -e "$own.old-$$" ] || mv "$own.old-$$" "$own"
    fail "The new version could not be put in place, so nothing was changed. Run this again."
  fi
  cp "$own/starter/robin" "$work/robin"
  chmod 755 "$work/robin"
  mv -f "$work/robin" "$dir/robin"
  if [ -f "$dir/current" ] && [ "$(cat "$dir/current")" != "$version" ]; then cp "$dir/current" "$dir/previous"; fi
  printf '%s' "$version" >"$dir/current"
  rm -f "${dir:?}/next"
  [ -n "$taken" ] || ln -sf "$dir/robin" "$bin/robin"
  ln -sf "$dir/robin" "$bin/robincode"
  # For uninstalling, where ROBINCODE_BIN_DIR is not named again. Not `bin`: in ~/.local that is a folder of the person's.
  printf '%s' "$bin" >"$dir/current.bin"

  # --selfcheck loads the whole program and keeps its compiled code, so the first chat is not the slow one.
  got="$("$bin/robincode" --selfcheck)" || fail "RobinCLI was installed in $dir but didn't start."
  [ "$got" = "$version" ] || fail "RobinCLI was installed but answered '$got' instead of $version."

  echo "RobinCLI $version is installed."
  # What `robin` opens in a new terminal: the first one on the PATH, or ours when its folder is now put in front.
  first=$(command -v robin || true)
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) if [ -z "${ROBINCODE_NO_MODIFY_PATH:-}" ] || [ -z "$first" ]; then first=$bin/robin; fi ;;
  esac
  word=robin
  if [ "$(readlink "$first" || true)" != "$dir/robin" ]; then
    word=robincode
    echo '`robin` opens another program on this computer. Type `robincode` for this one.'
  fi
  case ":$PATH:" in
    *":$bin:"*) echo "Next: $word" ;;
    *)
      # A container sets no SHELL; the person's entry says which one it is.
      shell=${SHELL:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)}
      case $shell in
        */zsh) rc="${ZDOTDIR:-$HOME}/.zshrc" line="export PATH=\"$bin:\$PATH\"" ;;
        */bash) rc="$HOME/.bashrc" line="export PATH=\"$bin:\$PATH\"" ;;
        */fish) rc="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/robincode.fish" line="fish_add_path \"$bin\"" ;;
        *) rc="$HOME/.profile" line="export PATH=\"$bin:\$PATH\"" ;;
      esac
      # A Mac opens login shells, which read .bash_profile and not .bashrc.
      if [ "$os" = darwin ] && [ "${rc##*/}" = .bashrc ]; then rc="$HOME/.bash_profile"; fi
      if [ -n "${ROBINCODE_NO_MODIFY_PATH:-}" ]; then
        echo "$bin is not on your PATH. Add it, or run $bin/$word"
      elif grep -qF "$line # RobinCode" "$rc" 2>/dev/null ||
        { mkdir -p "$(dirname "$rc")" && { printf '\n%s # RobinCode\n' "$line" >>"$rc"; }; } 2>/dev/null; then
        echo "Added $bin to your PATH in $rc. Open a new terminal, then type: $word"
      else
        # A shell file that is read-only, as with home-manager. The program is installed all the same.
        echo "$bin is not on your PATH. Add it, or run $bin/$word"
      fi
      ;;
  esac
}

main "$@"

#!/bin/sh
# Installs the HeyRobin CLI __VERSION__ on macOS and Linux:
#
#   curl -fsSL __BASE__/install.sh | sh
#
# It downloads one file for this machine from __BASE__, checks it against the SHA-256 written below and puts heyrobin
# in ~/.local/bin. No sudo, and nothing else is installed. Set HEYROBIN_INSTALL_DIR to pick another folder.
# Everything runs from the last line, so a download cut short runs nothing.
# scripts/release.mjs writes this file; the template is cli/install/install.sh.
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
    *) fail "HeyRobin CLI has no file for $(uname -s)." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) cpu=x64 ;;
    arm64 | aarch64) cpu=arm64 ;;
    *) fail "HeyRobin CLI has no file for $(uname -m)." ;;
  esac
  # A shell under Rosetta says x86_64 on an Apple silicon Mac; the native file is the one to install.
  if [ "$os-$cpu" = darwin-x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then cpu=arm64; fi

  case "$os-$cpu" in
__FILES__
    *) fail "HeyRobin CLI $version has no file for $os-$cpu." ;;
  esac

  dir="${HEYROBIN_INSTALL_DIR:-$HOME/.local/bin}"
  mkdir -p "$dir"
  packed="$dir/.heyrobin-download.gz"
  fresh="$dir/.heyrobin-download"
  trap 'rm -f "$packed" "$fresh"' EXIT
  trap 'exit 1' INT TERM

  echo "Downloading HeyRobin CLI $version ($((size / 1048576)) MB)..."
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar -o "$packed" "$base/$version/$file"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$packed" "$base/$version/$file"
  else
    fail "Neither curl nor wget is here to download with."
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$packed" | cut -d ' ' -f 1)"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$packed" | cut -d ' ' -f 1)"
  else
    fail "Neither sha256sum nor shasum is here, so the download can't be checked."
  fi
  [ "$actual" = "$sum" ] || fail "The download doesn't match the SHA-256 in this script, so nothing was installed."

  gzip -dc "$packed" >"$fresh"
  chmod 755 "$fresh"
  mv -f "$fresh" "$dir/heyrobin"
  ln -sf heyrobin "$dir/heyrobincli"
  ln -sf heyrobin "$dir/robin"

  got="$("$dir/heyrobin" --version)" || fail "heyrobin was installed in $dir but didn't start."
  [ "$got" = "$version" ] || fail "heyrobin was installed but answered '$got' instead of $version."

  echo "HeyRobin CLI $version is installed in $dir."
  case ":$PATH:" in
    *":$dir:"*) ;;
    *)
      case "${SHELL:-}" in
        */zsh) rc="$HOME/.zshrc" ;;
        */bash) rc="$HOME/.bashrc" ;;
        *) rc="$HOME/.profile" ;;
      esac
      echo "That folder isn't on your PATH yet. Add it with:"
      echo "  echo 'export PATH=\"$dir:\$PATH\"' >> $rc"
      echo "then open a new terminal."
      ;;
  esac
  echo "Next: heyrobin login"
}

main "$@"

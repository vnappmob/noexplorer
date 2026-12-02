#!/bin/sh
# Cargo for `tauri dev` on macOS (src-tauri/tauri.macos.conf.json → build.runner).
#
# Debug builds are ad-hoc signed by the linker, with a new code hash on every build. Keychain
# remembers apps by their signature, so every rebuild asked again for each account's secret,
# even after "Always Allow". This signs the debug binary with a fixed identity and identifier
# after each build: answer "Always Allow" once per account and later rebuilds no longer ask.
#
# Identity: $NOEXPLORER_DEV_SIGN (a name or SHA-1 from `security find-identity -v -p codesigning`),
# else the first valid "Apple Development" one; "-" or none found = no signing (as before).
# Release builds (--release) and every other cargo command pass straight through.
set -e

# Signs the debug binary (see above). Quiet: a failure only means Keychain asks again.
sign() {
  bin="${CARGO_TARGET_DIR:-target}/debug/noexplorer"
  [ -f "$bin" ] || return 0
  id="${NOEXPLORER_DEV_SIGN:-}"
  if [ -z "$id" ]; then
    id=$(security find-identity -v -p codesigning 2>/dev/null | grep -v CSSMERR | grep -m1 '"Apple Development' | awk '{print $2}')
  fi
  [ -n "$id" ] && [ "$id" != "-" ] || return 0
  codesign --force --sign "$id" --identifier com.vnappmob.noexplorer.dev --timestamp=none "$bin" 2>/dev/null ||
    echo "dev-cargo: couldn't sign $bin; Keychain will ask again after rebuilds" >&2
}

case " $* " in *" --release "*) exec cargo "$@" ;; esac

case "$1" in
  build)
    cargo "$@"
    sign
    ;;
  run)
    # `tauri dev` runs `cargo run <flags> -- <app args>`: build with the same flags, sign, then
    # run the binary the way cargo would have (cargo replaces itself with it too).
    shift
    flags=""
    while [ $# -gt 0 ] && [ "$1" != "--" ]; do
      flags="$flags $1"
      shift
    done
    [ $# -gt 0 ] && shift
    # shellcheck disable=SC2086 # tauri's flags are single words
    cargo build $flags
    sign
    exec "${CARGO_TARGET_DIR:-target}/debug/noexplorer" "$@"
    ;;
  *) exec cargo "$@" ;;
esac

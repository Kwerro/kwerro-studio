#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Installs the latest Kwerro Studio on Linux:
#
#   wget -qO- https://kwerro.com/install.sh | sh
#   curl -fsSL https://kwerro.com/install.sh | sh
#
# It picks the package your distribution installs natively (.deb for Debian, Ubuntu and their
# relatives, .rpm for Fedora, RHEL and openSUSE) and lets the package manager install what it
# needs. Elsewhere (Arch, Manjaro and the rest) it installs the AppImage for your user, with a
# menu entry, and installs FUSE 2 where it knows how. Every download is checked against the
# release's SHA256SUMS, and when gpg is present, SHA256SUMS is checked against Kwerro's release
# key, whose fingerprint is below.
#
# Options (after "sh -s --" when piped, e.g. "wget -qO- https://kwerro.com/install.sh | sh -s -- --appimage"):
#   --appimage         install the AppImage even where a .deb or .rpm fits
#   --version X.Y.Z    install that release instead of the latest
#   --help             show this
#
# Root is needed for .deb and .rpm (through sudo or doas); the AppImage goes in your home folder.

set -eu

REPO='Kwerro/kwerro-studio'
RELEASE_KEY_FINGERPRINT='116F91338F2ADBDD04BDB22889F3F0FA47AFA80B'

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
fail() {
  printf 'Kwerro install: %s\n' "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Installs the latest Kwerro Studio on Linux: the .deb or .rpm where your distribution takes one,
otherwise the AppImage for your user.

  wget -qO- https://kwerro.com/install.sh | sh
  wget -qO- https://kwerro.com/install.sh | sh -s -- [options]

Options:
  --appimage         install the AppImage even where a .deb or .rpm fits
  --version X.Y.Z    install that release instead of the latest
  --help             show this

More: https://kwerro.com/download#linux-install
EOF
}

# Downloads $1 to $2 with curl or wget.
fetch() {
  if have curl; then
    curl -fsSL --retry 3 -o "$2" "$1"
  elif have wget; then
    wget -q --tries=3 -O "$2" "$1"
  else
    fail 'needs curl or wget.'
  fi
}

# Runs a command as root, through sudo or doas when not root already. Package managers get no
# input (the script itself may be arriving on standard input), so they run non-interactively.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@" </dev/null
  elif have sudo; then
    sudo "$@" </dev/null
  elif have doas; then
    doas "$@" </dev/null
  else
    fail "needs root for: $*. Run as root, or install sudo or doas."
  fi
}

sha256_of() {
  if have sha256sum; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif have shasum; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail 'needs sha256sum to check the download.'
  fi
}

# The distribution's ID and ID_LIKE from os-release, lowercased, in one string.
distro_ids() {
  # Loop variables are global in sh: each function's own names keep them apart.
  for os_release in /etc/os-release /usr/lib/os-release; do
    if [ -r "$os_release" ]; then
      # shellcheck disable=SC1090
      (. "$os_release" && printf '%s %s\n' "${ID:-}" "${ID_LIKE:-}") | tr '[:upper:]' '[:lower:]'
      return
    fi
  done
  say ''
}

has_word() {
  case " $1 " in
    *" $2 "*) return 0 ;;
    *) return 1 ;;
  esac
}

# Whether the dynamic linker can find a library, e.g. libfuse.so.2.
has_library() {
  for ldconfig_path in ldconfig /sbin/ldconfig /usr/sbin/ldconfig; do
    if have "$ldconfig_path" || [ -x "$ldconfig_path" ]; then
      "$ldconfig_path" -p 2>/dev/null | grep -q "[[:space:]]$1 " && return 0
      break
    fi
  done
  for lib_dir in /lib /lib64 /usr/lib /usr/lib64 /lib/*-linux-gnu /usr/lib/*-linux-gnu; do
    [ -e "$lib_dir/$1" ] && return 0
  done
  return 1
}

main() {
  version="${KWERRO_VERSION:-}"
  format="${KWERRO_FORMAT:-}"
  while [ $# -gt 0 ]; do
    case "$1" in
      --appimage) format=appimage ;;
      --version)
        [ $# -ge 2 ] || fail '--version needs a version, e.g. --version 0.1.1'
        version="${2#v}"
        shift
        ;;
      --version=*) version="${1#--version=}" && version="${version#v}" ;;
      -h | --help)
        usage
        return 0
        ;;
      *) fail "unknown option: $1 (try --help)" ;;
    esac
    shift
  done

  [ "$(uname -s)" = Linux ] ||
    fail 'this script is for Linux. For macOS and Windows see https://kwerro.com/download'

  case "$(uname -m)" in
    x86_64 | amd64) deb_arch=amd64 rpm_arch=x86_64 appimage_arch=x86_64 ;;
    aarch64 | arm64) deb_arch=arm64 rpm_arch=aarch64 appimage_arch=arm64 ;;
    *) fail "Kwerro Studio is built for x86_64 and arm64, not $(uname -m)." ;;
  esac

  if have ldd && ldd --version 2>&1 | grep -qi musl; then
    fail 'Kwerro Studio needs glibc; musl systems such as Alpine cannot run it.'
  fi

  ids="$(distro_ids)"
  if [ -z "$format" ]; then
    if has_word "$ids" nixos; then
      fail 'on NixOS, download the AppImage from https://kwerro.com/download and run it with appimage-run.'
    elif (has_word "$ids" debian || has_word "$ids" ubuntu) && have apt-get; then
      format=deb
    elif has_word "$ids" suse || has_word "$ids" opensuse || has_word "$ids" sles; then
      have zypper && format=zypper || format=appimage
    elif (has_word "$ids" fedora || has_word "$ids" rhel || has_word "$ids" centos) &&
      (have dnf || have yum); then
      format=rpm
    else
      format=appimage
    fi
  fi
  case "$format" in
    deb | rpm | zypper | appimage) ;;
    *) fail "unknown KWERRO_FORMAT: $format (deb, rpm, zypper or appimage)" ;;
  esac

  work="$(mktemp -d)"
  # apt reads local packages as its own unprivileged user.
  chmod 755 "$work"
  trap 'rm -rf "$work"' EXIT
  trap 'exit 130' INT TERM

  # SHA256SUMS names every file of the release, so it also says which version "latest" is.
  if [ -n "$version" ]; then
    base="https://github.com/$REPO/releases/download/v$version"
  else
    base="https://github.com/$REPO/releases/latest/download"
  fi
  step 'Finding the release'
  fetch "$base/SHA256SUMS" "$work/SHA256SUMS" ||
    fail "cannot download $base/SHA256SUMS. Is the version right, and is GitHub reachable?"

  case "$format" in
    deb) pattern="Kwerro-Studio-[0-9][^ ]*-linux-$deb_arch\\.deb" ;;
    rpm | zypper) pattern="Kwerro-Studio-[0-9][^ ]*-linux-$rpm_arch\\.rpm" ;;
    appimage) pattern="Kwerro-Studio-[0-9][^ ]*-linux-$appimage_arch\\.AppImage" ;;
  esac
  file="$(sed -n "s/^[0-9a-f]\\{64\\}  \\*\\{0,1\\}\\($pattern\\)\$/\\1/p" "$work/SHA256SUMS" | head -n 1)"
  [ -n "$file" ] || fail "this release has no $format package for $(uname -m)."
  expected="$(grep "  \\*\\{0,1\\}$file\$" "$work/SHA256SUMS" | cut -d ' ' -f 1)"
  found_version="$(say "$file" | sed 's/^Kwerro-Studio-\([0-9][^-]*\(-[a-z][a-z0-9.]*\)\{0,1\}\)-linux-.*/\1/')"
  base="https://github.com/$REPO/releases/download/v$found_version"
  say "Kwerro Studio $found_version, $file"

  verify_signature

  step "Downloading $file"
  fetch "$base/$file" "$work/$file"
  [ "$(sha256_of "$work/$file")" = "$expected" ] ||
    fail "$file does not match its SHA-256 in SHA256SUMS. Nothing was installed."
  chmod 644 "$work/$file"
  say 'SHA-256 matches.'

  case "$format" in
    deb)
      step 'Installing with apt'
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$work/$file"
      # shellcheck disable=SC2086
      ensure_libraries $RUNTIME_LIBRARIES
      installed_hint 'apt remove kwerro-studio'
      ;;
    rpm)
      step 'Installing with dnf'
      if have dnf; then
        as_root dnf install -y "$work/$file"
      else
        as_root yum install -y "$work/$file"
      fi
      # shellcheck disable=SC2086
      ensure_libraries $RUNTIME_LIBRARIES
      installed_hint 'dnf remove kwerro-studio'
      ;;
    zypper)
      step 'Installing with zypper'
      # The .rpm carries no RPM signature; it was checked against SHA256SUMS above.
      as_root zypper --non-interactive install --allow-unsigned-rpm "$work/$file"
      # shellcheck disable=SC2086
      ensure_libraries $RUNTIME_LIBRARIES
      installed_hint 'zypper remove kwerro-studio'
      ;;
    appimage) install_appimage ;;
  esac
}

# Checks SHA256SUMS.asc with the release key, when gpg is installed. The key comes with the
# release, so its fingerprint is compared with the one in this script.
verify_signature() {
  if ! have gpg; then
    say 'gpg is not installed: checking SHA-256 only, not the release signature.'
    return
  fi
  fetch "$base/SHA256SUMS.asc" "$work/SHA256SUMS.asc"
  fetch "$base/release-key.asc" "$work/release-key.asc"
  mkdir -m 700 "$work/gnupg"
  GNUPGHOME="$work/gnupg" gpg --batch --quiet --import "$work/release-key.asc" 2>/dev/null ||
    fail 'cannot read the release key.'
  status="$(GNUPGHOME="$work/gnupg" gpg --batch --status-fd 1 --verify "$work/SHA256SUMS.asc" \
    "$work/SHA256SUMS" 2>/dev/null || true)"
  say "$status" | grep -q "^\\[GNUPG:\\] VALIDSIG .*$RELEASE_KEY_FINGERPRINT\$" ||
    fail "SHA256SUMS is not signed by Kwerro's release key ($RELEASE_KEY_FINGERPRINT). Nothing was installed."
  say "SHA256SUMS is signed by Kwerro's release key."
}

# Installs packages from the distribution, when this script knows its package manager.
install_system_packages() {
  if have pacman; then
    as_root pacman -S --needed --noconfirm "$@"
  elif have apt-get; then
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif have dnf; then
    as_root dnf install -y "$@"
  elif have zypper; then
    as_root zypper --non-interactive install "$@"
  elif have xbps-install; then
    as_root xbps-install -y "$@"
  else
    return 1
  fi
}

# The first of the named apt packages that apt knows (Ubuntu 24.04 renamed some, e.g. libasound2t64).
apt_pick() {
  for apt_package in "$@"; do
    if apt-cache show "$apt_package" >/dev/null 2>&1; then
      say "$apt_package"
      return
    fi
  done
  say "$1"
}

# The package that provides a library, for the package manager in use; nothing when unknown.
package_for() {
  if have pacman; then
    case "$1" in
      libfuse.so.2) say fuse2 ;; libz.so) say zlib ;; libasound.so.2) say alsa-lib ;;
      libgbm.so.1) say mesa ;; libgtk-3.so.0) say gtk3 ;; libnss3.so) say nss ;;
    esac
  elif have apt-get; then
    case "$1" in
      libfuse.so.2) apt_pick libfuse2t64 libfuse2 ;; libz.so) say zlib1g-dev ;;
      libasound.so.2) apt_pick libasound2t64 libasound2 ;; libgbm.so.1) say libgbm1 ;;
      libgtk-3.so.0) apt_pick libgtk-3-0t64 libgtk-3-0 ;; libnss3.so) say libnss3 ;;
    esac
  elif have dnf; then
    case "$1" in
      libfuse.so.2) say fuse-libs ;; libz.so) say zlib-devel ;; libasound.so.2) say alsa-lib ;;
      libgbm.so.1) say mesa-libgbm ;; libgtk-3.so.0) say gtk3 ;; libnss3.so) say nss ;;
    esac
  elif have zypper; then
    case "$1" in
      libfuse.so.2) say libfuse2 ;; libz.so) say zlib-devel ;; libasound.so.2) say libasound2 ;;
      libgbm.so.1) say libgbm1 ;; libgtk-3.so.0) say libgtk-3-0 ;; libnss3.so) say mozilla-nss ;;
    esac
  elif have xbps-install; then
    case "$1" in
      libfuse.so.2) say fuse ;; libz.so) say zlib-devel ;; libasound.so.2) say alsa-lib ;;
      libgbm.so.1) say libgbm ;; libgtk-3.so.0) say gtk+3 ;; libnss3.so) say nss ;;
    esac
  fi
}

# Installs the packages for whichever of the named libraries the system lacks.
ensure_libraries() {
  missing_libraries=''
  missing_packages=''
  for library in "$@"; do
    has_library "$library" && continue
    missing_libraries="$missing_libraries $library"
    library_package="$(package_for "$library")"
    [ -n "$library_package" ] && missing_packages="$missing_packages $library_package"
  done
  [ -n "$missing_libraries" ] || return 0

  step "Installing libraries Kwerro Studio needs:${missing_packages:-$missing_libraries}"
  # shellcheck disable=SC2086
  if [ -z "$missing_packages" ] || ! install_system_packages $missing_packages; then
    say "Could not install them. Install the packages that provide$missing_libraries with your package manager."
    case "$missing_libraries" in
      *libfuse.so.2*) say 'Without FUSE 2 the AppImage still starts with APPIMAGE_EXTRACT_AND_RUN=1 set, more slowly.' ;;
    esac
  fi
}

# What Electron needs that some minimal installs lack, and the .deb and .rpm of 0.1.1 did not
# ask for. The AppImage brings none of the system's libraries; FUSE 2 mounts it and, on arm64,
# its runtime links to zlib's unversioned libz.so.
RUNTIME_LIBRARIES='libasound.so.2 libgbm.so.1'
APPIMAGE_LIBRARIES='libfuse.so.2 libgtk-3.so.0 libnss3.so libasound.so.2 libgbm.so.1'

install_appimage() {
  data="${XDG_DATA_HOME:-$HOME/.local/share}"
  dir="$data/kwerro-studio"
  app="$dir/Kwerro-Studio.AppImage"
  bin="$HOME/.local/bin"

  if [ "$appimage_arch" = arm64 ]; then
    # shellcheck disable=SC2086
    ensure_libraries $APPIMAGE_LIBRARIES libz.so
  else
    # shellcheck disable=SC2086
    ensure_libraries $APPIMAGE_LIBRARIES
  fi

  step "Installing the AppImage in $dir"
  mkdir -p "$dir" "$bin" "$data/applications" "$data/icons/hicolor/1024x1024/apps"
  # Replaced whole, so a running copy keeps its file.
  cp "$work/$file" "$app.new"
  chmod 755 "$app.new"
  mv -f "$app.new" "$app"
  ln -sf "$app" "$bin/kwerro-studio"

  # The menu entry and icon come from inside the AppImage; extracting them needs no FUSE.
  (cd "$work" && "$app" --appimage-extract 'kwerro-studio.desktop' >/dev/null 2>&1 &&
    "$app" --appimage-extract 'usr/share/icons/hicolor/1024x1024/apps/kwerro-studio.png' >/dev/null 2>&1) || true
  icon="$work/squashfs-root/usr/share/icons/hicolor/1024x1024/apps/kwerro-studio.png"
  [ -f "$icon" ] && cp "$icon" "$data/icons/hicolor/1024x1024/apps/kwerro-studio.png"
  # Exec runs the AppImage itself, whose launcher turns the sandbox off only where the system
  # does not allow it (the menu entry inside the AppImage always turns it off).
  {
    say '[Desktop Entry]'
    say 'Name=Kwerro Studio'
    say 'Comment=Kwerro: a free, open-source GUI for MongoDB.'
    say "Exec=\"$app\" %U"
    say 'Icon=kwerro-studio'
    say 'Terminal=false'
    say 'Type=Application'
    say 'StartupWMClass=Kwerro Studio'
    say 'Categories=Development;'
  } >"$data/applications/kwerro-studio.desktop"
  have update-desktop-database && update-desktop-database "$data/applications" >/dev/null 2>&1 || true

  say ''
  say "Kwerro Studio $found_version is installed. Start it from your applications menu or with kwerro-studio."
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) say "($bin is not on your PATH: add it, or run $app.)" ;;
  esac
  say 'It updates itself once you turn on update checks in Settings.'
  say "To remove it: rm -rf \"$dir\" \"$bin/kwerro-studio\" \"$data/applications/kwerro-studio.desktop\" \"$data/icons/hicolor/1024x1024/apps/kwerro-studio.png\""
}

installed_hint() {
  say ''
  say "Kwerro Studio $found_version is installed. Start it from your applications menu or with kwerro-studio."
  say 'Kwerro tells you when a new version is out; run this script again to install it.'
  say "To remove it: sudo $1"
}

# Everything runs from here, so a download cut short runs nothing.
main "$@"

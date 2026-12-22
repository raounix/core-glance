#!/usr/bin/env bash
# Build and install the extension for the current user.
set -euo pipefail
cd "$(dirname "$0")"
UUID=core-glance@raounix.github.io
mkdir -p dist
glib-compile-schemas schemas/
gnome-extensions pack --force --extra-source=lib --schema=schemas/org.gnome.shell.extensions.core-glance.gschema.xml -o dist .
gnome-extensions install --force "dist/$UUID.shell-extension.zip"
gnome-extensions enable "$UUID" 2>/dev/null || true
echo "Installed. On Wayland, log out and back in, then run: gnome-extensions enable $UUID"

# CoreGlance

A GNOME Shell extension that puts CPU, GPU and network stats in the top bar.

```
CPU 34% 72° │ GPU 18% 52° │ ↓ 1.2 MB/s ↑ 80 KB/s
```

## Features

- **CPU:** total usage and package temperature, plus one row per physical core with core type (P/E/LP), temperature, usage and frequency
- **GPU:** usage and temperature on NVIDIA (via `nvidia-smi`), AMD and Intel via sysfs (Intel shows frequency, since i915 exposes no usage without root)
- **Network:** live speed per interface, and today's and this month's download/upload, kept across reboots
- **Per-app network usage** (optional, uses `nethogs`)
- Temperatures coloured green / yellow / red
- Each panel segment can be switched on or off; refresh interval and hidden interfaces are configurable

## Requirements

- GNOME Shell 50
- Optional: `nvidia-smi` for NVIDIA GPUs
- Optional, for per-app usage: `nethogs` with network capabilities:

  ```bash
  sudo apt install nethogs
  sudo setcap cap_net_admin,cap_net_raw+ep /usr/sbin/nethogs
  ```

## Install

```bash
git clone https://github.com/raounix/core-glance.git
cd core-glance
./install.sh
```

On Wayland, log out and back in, then:

```bash
gnome-extensions enable core-glance@raounix.github.io
```

Settings: `gnome-extensions prefs core-glance@raounix.github.io`

## Tests

```bash
gjs -m tests/test_lib.js
```

## License

[GPL-2.0-or-later](LICENSE)

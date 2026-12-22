// Per-application network usage, read from `nethogs -t` (trace mode).
//
// Trace output (nethogs 0.8.8, src/cui.cpp Line::log):
//   "\nRefreshing:\n" then one line per process:
//   "<argv0>[ <args>]/<pid>/<uid>\t<sent>\t<recv>"
// With `-v 2` the values are cumulative bytes per process since nethogs started.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const LINE_RE = /^(.+)\/(\d+)\/(\d+)\t([-+.\deE]+)\t([-+.\deE]+)\s*$/;
const INTERPRETERS = new Set(['python', 'python2', 'python3', 'node', 'nodejs', 'java', 'ruby', 'perl',
    'bash', 'sh', 'zsh', 'php', 'deno', 'bun', 'gjs', 'electron']);
const VPN_RE = /(throne|nekoray|nekobox|sing-?box|xray|v2ray|clash|mihomo|hiddify|openvpn|wireguard|wg-quick|tailscaled|openconnect|outline|psiphon|tor)/i;

const base = p => p.split('/').filter(Boolean).pop() ?? p;

export function appName(cmd) {
    const parts = cmd.trim().split(/\s+/);
    const exe = base(parts[0]);
    if (INTERPRETERS.has(exe) || INTERPRETERS.has(exe.replace(/[\d.]+$/, ''))) {
        const script = parts.slice(1).find(a => !a.startsWith('-'));
        if (script)
            return `${base(script)} (${exe})`;
    }
    return exe;
}

export function parseNethogsLine(line) {
    const m = LINE_RE.exec(line);
    if (!m)
        return null;
    const sent = parseFloat(m[4]), recv = parseFloat(m[5]);
    if (Number.isNaN(sent) || Number.isNaN(recv))
        return null;
    const raw = m[1];
    return {
        name: raw.startsWith('unknown ') ? raw : appName(raw),
        pid: parseInt(m[2], 10),
        uid: parseInt(m[3], 10),
        sent,
        recv,
    };
}

export function isVpnClient(name) {
    return VPN_RE.test(name);
}

export function classifyNethogsError(text) {
    return /(permission|not permitted|root|capabilit|EPERM)/i.test(text) ? 'noperm' : 'error';
}

// Turns cumulative per-process counters into per-app deltas.
export class AppAccounting {
    constructor() {
        this._prev = new Map(); // "pid|name" -> {sent, recv}
    }

    reset() {
        this._prev.clear();
    }

    // entries: [{name, pid, sent, recv}] → Map<name, {drx, dtx}>
    ingest(entries) {
        const out = new Map();
        const seen = new Map();
        for (const e of entries) {
            const key = `${e.pid}|${e.name}`;
            const p = this._prev.get(key);
            let drx = p ? e.recv - p.recv : e.recv;
            let dtx = p ? e.sent - p.sent : e.sent;
            if (drx < 0 || dtx < 0) { // counter restarted (pid reused / gc'd): count current value
                drx = Math.max(0, drx < 0 ? e.recv : drx);
                dtx = Math.max(0, dtx < 0 ? e.sent : dtx);
            }
            seen.set(key, {sent: e.sent, recv: e.recv});
            const o = out.get(e.name) ?? {drx: 0, dtx: 0};
            o.drx += drx;
            o.dtx += dtx;
            out.set(e.name, o);
        }
        // keep entries for processes nethogs did not print this round (it can skip idle ones)
        for (const [k, v] of seen)
            this._prev.set(k, v);
        return out;
    }
}

function findNethogs() {
    return GLib.find_program_in_path('nethogs') ??
        (GLib.file_test('/usr/sbin/nethogs', GLib.FileTest.IS_EXECUTABLE) ? '/usr/sbin/nethogs' : null);
}

const RETRY_SEC = 60;
const FLUSH_MS = 150;

// Runs nethogs in the background and keeps per-app speeds; totals go to a UsageStore.
export class AppTracker {
    constructor(store) {
        this._store = store;
        this._acc = new AppAccounting();
        this._speeds = new Map();
        this._state = 'starting';
        this._message = '';
        this._devKey = null;
        this._interval = 2;
        this._batch = [];
        this._lastFlush = GLib.get_monotonic_time();
    }

    // devices: interface names to watch. Restarts nethogs only when the set changes.
    setDevices(devices, intervalSec) {
        const key = `${intervalSec}:${[...devices].sort().join(',')}`;
        if (key === this._devKey)
            return;
        this._devKey = key;
        this._devices = [...devices].sort();
        this._interval = intervalSec;
        this._restart();
    }

    _restart() {
        this._kill();
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        const bin = findNethogs();
        if (!bin) {
            this._state = 'missing';
            return;
        }
        if (!this._devices.length) {
            this._state = 'nodev';
            return;
        }
        try {
            this._proc = Gio.Subprocess.new(
                [bin, '-t', '-C', '-l', '-v', '2', '-d', String(this._interval), ...this._devices],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            this._state = 'error';
            this._message = e.message;
            return;
        }
        this._state = 'starting';
        this._message = '';
        this._stderr = [];
        this._acc.reset();
        this._batch = [];
        // first batch covers one refresh period
        this._lastFlush = GLib.get_monotonic_time() - this._interval * 1e6;
        const proc = this._proc;
        this._cancel = new Gio.Cancellable();
        this._readLines(proc.get_stdout_pipe(), line => this._onLine(line));
        this._readLines(proc.get_stderr_pipe(), line => {
            this._stderr.push(line);
            if (this._stderr.length > 8)
                this._stderr.shift();
        });
        proc.wait_async(this._cancel, () => {
            if (proc !== this._proc)
                return; // replaced or stopped on purpose
            this._proc = null;
            const err = this._stderr.join('\n').trim();
            this._state = classifyNethogsError(err || 'exited');
            this._message = err.split('\n').pop() ?? '';
            this._speeds.clear();
            this._retryId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, RETRY_SEC, () => {
                this._retryId = 0;
                this._restart();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _readLines(stream, onLine) {
        const data = new Gio.DataInputStream({base_stream: stream});
        const cancel = this._cancel;
        const next = () => {
            data.read_line_async(GLib.PRIORITY_LOW, cancel, (s, res) => {
                let line;
                try {
                    [line] = s.read_line_finish_utf8(res);
                } catch {
                    return; // cancelled or closed
                }
                if (line === null)
                    return; // EOF
                onLine(line);
                next();
            });
        };
        next();
    }

    _onLine(line) {
        const e = parseNethogsLine(line);
        if (!e)
            return;
        this._state = 'ok';
        this._batch.push(e);
        if (!this._flushId) {
            this._flushId = GLib.timeout_add(GLib.PRIORITY_LOW, FLUSH_MS, () => {
                this._flushId = 0;
                this._flush();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _flush() {
        const now = GLib.get_monotonic_time();
        const dt = Math.max(0.5, (now - this._lastFlush) / 1e6);
        this._lastFlush = now;
        const deltas = this._acc.ingest(this._batch);
        this._batch = [];
        const date = new Date();
        this._speeds.clear();
        for (const [name, d] of deltas) {
            this._store.add(name, d.drx, d.dtx, date);
            this._speeds.set(name, {rxSpeed: d.drx / dt, txSpeed: d.dtx / dt});
        }
    }

    snapshot() {
        // Speeds older than three refreshes are stale (nethogs stalled or nothing printed).
        const stale = (GLib.get_monotonic_time() - this._lastFlush) / 1e6 > this._interval * 3;
        const rows = [...this._speeds].map(([name, s]) => ({
            name,
            rxSpeed: stale ? 0 : s.rxSpeed,
            txSpeed: stale ? 0 : s.txSpeed,
            vpn: isVpnClient(name),
        }));
        return {state: this._state, message: this._message, rows};
    }

    _kill() {
        if (this._flushId) {
            GLib.source_remove(this._flushId);
            this._flushId = 0;
        }
        this._cancel?.cancel();
        this._cancel = null;
        const proc = this._proc;
        this._proc = null;
        proc?.force_exit();
    }

    stop() {
        this._kill();
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        this._devKey = null;
        this._state = 'off';
    }
}

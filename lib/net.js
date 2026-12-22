// Per-interface network counters from /proc/net/dev.
import {readText} from './sysfs.js';

export function parseNetDev(text) {
    const map = new Map();
    for (const line of text.split('\n').slice(2)) {
        const idx = line.indexOf(':');
        if (idx < 0)
            continue;
        const name = line.slice(0, idx).trim();
        const f = line.slice(idx + 1).trim().split(/\s+/).map(Number);
        map.set(name, {rx: f[0], tx: f[8]});
    }
    return map;
}

export function interfaceKind(name) {
    if (name === 'lo')
        return 'Loopback';
    if (/^(wl|wlan|ath|ra)/.test(name))
        return 'Wi-Fi';
    if (/^(en|eth|em)/.test(name))
        return 'LAN';
    if (/(tun|tap|wg|ppp|vpn|tailscale|zt)/.test(name))
        return 'VPN';
    if (/^(docker|veth|br-|virbr|vnet|cni|flannel|lxc)/.test(name))
        return 'Docker';
    if (/^(ww|usb|rmnet)/.test(name))
        return 'Mobile';
    return '';
}

function isUp(name) {
    const state = readText(`/sys/class/net/${name}/operstate`)?.trim();
    // tun devices report "unknown" while working
    return state === 'up' || state === 'unknown';
}

export class NetMonitor {
    constructor() {
        this._prev = null;
    }

    // Returns {rows, deltas}; deltas = Map<name,{drx,dtx}> since last update (never negative).
    update(dtSec) {
        const text = readText('/proc/net/dev');
        const cur = text ? parseNetDev(text) : new Map();
        const rows = [];
        const deltas = new Map();
        for (const [name, c] of cur) {
            const p = this._prev?.get(name);
            const drx = p ? Math.max(0, c.rx - p.rx) : 0;
            const dtx = p ? Math.max(0, c.tx - p.tx) : 0;
            deltas.set(name, {drx, dtx});
            rows.push({
                name,
                kind: interfaceKind(name),
                up: isUp(name),
                rxSpeed: dtSec > 0 ? drx / dtSec : 0,
                txSpeed: dtSec > 0 ? dtx / dtSec : 0,
            });
        }
        this._prev = cur;
        const order = {'Wi-Fi': 0, LAN: 1, Mobile: 2, VPN: 3, '': 4, Docker: 5, Loopback: 6};
        rows.sort((a, b) => (b.up - a.up) || (order[a.kind] - order[b.kind]) || a.name.localeCompare(b.name));
        return {rows, deltas};
    }
}

// Memory, swap, load average and uptime from /proc.
import {readText} from './sysfs.js';

export function parseMeminfo(text) {
    const kv = {};
    for (const line of text.split('\n')) {
        const m = /^(\w+):\s+(\d+)/.exec(line);
        if (m)
            kv[m[1]] = parseInt(m[2], 10) * 1024;
    }
    const memTotal = kv.MemTotal ?? 0;
    const avail = kv.MemAvailable ?? kv.MemFree ?? 0;
    const swapTotal = kv.SwapTotal ?? 0;
    return {
        memTotal,
        memUsed: Math.max(0, memTotal - avail),
        swapTotal,
        swapUsed: Math.max(0, swapTotal - (kv.SwapFree ?? 0)),
    };
}

export function parseLoadavg(text) {
    return text.trim().split(/\s+/).slice(0, 3).map(Number);
}

export function parseUptime(text) {
    return Math.floor(parseFloat(text));
}

export class SystemMonitor {
    update() {
        return {
            ...parseMeminfo(readText('/proc/meminfo') ?? ''),
            load: parseLoadavg(readText('/proc/loadavg') ?? '0 0 0'),
            uptime: parseUptime(readText('/proc/uptime') ?? '0'),
        };
    }
}

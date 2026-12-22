// Pure formatting helpers (no GNOME Shell imports, testable with plain gjs).

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function fmtBytes(n) {
    if (!n || n < 0)
        return '0 B';
    let i = 0;
    while (n >= 1024 && i < UNITS.length - 1) {
        n /= 1024;
        i++;
    }
    return i === 0 ? `${Math.round(n)} B` : `${n.toFixed(1)} ${UNITS[i]}`;
}

export function fmtSpeed(bytesPerSec) {
    return `${fmtBytes(bytesPerSec)}/s`;
}

export function fmtTemp(c) {
    return c === null || c === undefined ? '—' : `${Math.round(c)}°`;
}

export function fmtPercent(p) {
    return p === null || p === undefined ? '—' : `${Math.round(p)}%`;
}

export function tempLevel(c) {
    if (c === null || c === undefined)
        return 'ok';
    if (c >= 85)
        return 'hot';
    if (c >= 70)
        return 'warm';
    return 'ok';
}

export function globMatch(pattern, name) {
    const re = new RegExp(`^${pattern.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return re.test(name);
}

export function matchesAny(patternsCsv, name) {
    return patternsCsv.split(',').map(p => p.trim()).filter(Boolean)
        .some(p => globMatch(p, name));
}

// Compact speed for the top bar: "0K", "80K", "1.3M", "15M", "1.2G".
export function fmtSpeedShort(bytesPerSec) {
    const n = Math.max(0, bytesPerSec || 0);
    const pick = (v, unit) => `${v < 10 ? v.toFixed(1) : Math.round(v)}${unit}`;
    if (n >= 1024 ** 3)
        return pick(n / 1024 ** 3, 'G');
    if (n >= 1024 ** 2)
        return pick(n / 1024 ** 2, 'M');
    return `${Math.round(n / 1024)}K`;
}

// "12m", "3h 12m", "2d 4h"
export function fmtDuration(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    if (d)
        return `${d}d ${h}h`;
    if (h)
        return `${h}h ${m}m`;
    return `${m}m`;
}

// Perceived brightness of an RGB colour (0–255 channels).
export function isLightColor(r, g, b) {
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5;
}

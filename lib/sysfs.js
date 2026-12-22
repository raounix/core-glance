// Small synchronous file helpers for /proc and /sys (tiny files, cheap to read).
import GLib from 'gi://GLib';

const decoder = new TextDecoder();

export function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch {
        return null;
    }
}

export function readInt(path) {
    const t = readText(path);
    if (t === null)
        return null;
    const n = parseInt(t.trim(), 10);
    return Number.isNaN(n) ? null : n;
}

export function listDir(path) {
    const out = [];
    try {
        const dir = GLib.Dir.open(path, 0);
        let name;
        while ((name = dir.read_name()) !== null)
            out.push(name);
        dir.close();
    } catch {
        // missing dir → empty list
    }
    return out;
}

// Parse a kernel cpu list like "0-11" or "0,2,4-6".
export function parseCpuList(text) {
    const set = new Set();
    if (!text)
        return set;
    for (const part of text.trim().split(',')) {
        if (!part)
            continue;
        const [a, b] = part.split('-').map(x => parseInt(x, 10));
        for (let i = a; i <= (b ?? a); i++)
            set.add(i);
    }
    return set;
}

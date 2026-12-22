// Persisted per-interface data usage, bucketed by local day and month.
import GLib from 'gi://GLib';

const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

export class UsageStore {
    constructor(path) {
        this._path = path;
        this._data = {};
        this._dirty = false;
    }

    load() {
        this._data = {};
        try {
            const [ok, bytes] = GLib.file_get_contents(this._path);
            if (ok) {
                const parsed = JSON.parse(new TextDecoder().decode(bytes));
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                    this._data = parsed;
            }
        } catch {
            // missing or corrupt file → start fresh
        }
    }

    save() {
        if (!this._dirty)
            return;
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o755);
            GLib.file_set_contents(this._path, JSON.stringify(this._data));
            this._dirty = false;
        } catch (e) {
            console.warn(`core-glance: cannot save usage: ${e.message}`);
        }
    }

    _entry(iface, date) {
        const day = dayKey(date), month = monthKey(date);
        let e = this._data[iface];
        if (!e)
            e = this._data[iface] = {day, month, dayRx: 0, dayTx: 0, monthRx: 0, monthTx: 0};
        if (e.month !== month) {
            Object.assign(e, {month, monthRx: 0, monthTx: 0});
            this._dirty = true;
        }
        if (e.day !== day) {
            Object.assign(e, {day, dayRx: 0, dayTx: 0});
            this._dirty = true;
        }
        return e;
    }

    add(iface, drx, dtx, date = new Date()) {
        drx = Math.max(0, drx || 0);
        dtx = Math.max(0, dtx || 0);
        const e = this._entry(iface, date);
        if (!drx && !dtx)
            return;
        e.dayRx += drx;
        e.dayTx += dtx;
        e.monthRx += drx;
        e.monthTx += dtx;
        this._dirty = true;
    }

    get(iface, date = new Date()) {
        const e = this._data[iface];
        if (!e)
            return {dayRx: 0, dayTx: 0, monthRx: 0, monthTx: 0};
        const sameMonth = e.month === monthKey(date);
        const sameDay = sameMonth && e.day === dayKey(date);
        return {
            dayRx: sameDay ? e.dayRx : 0,
            dayTx: sameDay ? e.dayTx : 0,
            monthRx: sameMonth ? e.monthRx : 0,
            monthTx: sameMonth ? e.monthTx : 0,
        };
    }

    names() {
        return Object.keys(this._data);
    }

    reset(iface = null) {
        if (iface === null)
            this._data = {};
        else
            delete this._data[iface];
        this._dirty = true;
    }
}

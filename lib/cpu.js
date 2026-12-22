// CPU usage (per logical CPU, aggregated per physical core) and coretemp temperatures.
import {readText, readInt, listDir, parseCpuList} from './sysfs.js';

export function parseProcStat(text) {
    const res = {total: null, cpus: new Map()};
    for (const line of text.split('\n')) {
        if (!line.startsWith('cpu'))
            continue;
        const parts = line.trim().split(/\s+/);
        const vals = parts.slice(1, 9).map(Number); // user nice system idle iowait irq softirq steal
        const idle = vals[3] + vals[4];
        const total = vals.reduce((a, b) => a + b, 0);
        if (parts[0] === 'cpu')
            res.total = {idle, total};
        else
            res.cpus.set(parseInt(parts[0].slice(3), 10), {idle, total});
    }
    return res;
}

function pct(a, b) {
    if (!a || !b)
        return 0;
    const dt = b.total - a.total;
    if (dt <= 0)
        return 0;
    return Math.min(100, Math.max(0, 100 * (1 - (b.idle - a.idle) / dt)));
}

export function cpuUsage(prev, cur) {
    const perCpu = new Map();
    if (!prev)
        return {total: 0, perCpu};
    for (const [id, c] of cur.cpus)
        perCpu.set(id, pct(prev.cpus.get(id), c));
    return {total: pct(prev.total, cur.total), perCpu};
}

function findHwmon(name) {
    for (const h of listDir('/sys/class/hwmon')) {
        const base = `/sys/class/hwmon/${h}`;
        if (readText(`${base}/name`)?.trim() === name)
            return base;
    }
    return null;
}

export class CpuMonitor {
    constructor() {
        this._prev = null;
        this._coretemp = findHwmon('coretemp') ?? findHwmon('k10temp');
        this._discoverTopology();
        this._discoverSensors();
    }

    _discoverTopology() {
        const pCpus = parseCpuList(readText('/sys/devices/cpu_core/cpus'));
        const eCpus = parseCpuList(readText('/sys/devices/cpu_atom/cpus'));
        const hybrid = pCpus.size > 0 && eCpus.size > 0;

        // Lowest max frequency among E-cores marks the low-power island (LP-E on Meteor Lake).
        const maxFreq = cpu => readInt(`/sys/devices/system/cpu/cpu${cpu}/cpufreq/cpuinfo_max_freq`);
        let lpFreq = null;
        if (hybrid) {
            const eFreqs = [...eCpus].map(maxFreq).filter(f => f !== null);
            const lo = Math.min(...eFreqs), hi = Math.max(...eFreqs);
            if (eFreqs.length && lo < hi)
                lpFreq = lo;
        }

        this._cores = new Map(); // coreId -> {coreId, type, cpus:[]}
        for (const entry of listDir('/sys/devices/system/cpu')) {
            const m = /^cpu(\d+)$/.exec(entry);
            if (!m)
                continue;
            const cpu = parseInt(m[1], 10);
            const coreId = readInt(`/sys/devices/system/cpu/cpu${cpu}/topology/core_id`);
            if (coreId === null)
                continue; // offline
            let type = '';
            if (hybrid) {
                if (pCpus.has(cpu))
                    type = 'P';
                else
                    type = lpFreq !== null && maxFreq(cpu) === lpFreq ? 'LP' : 'E';
            }
            if (!this._cores.has(coreId))
                this._cores.set(coreId, {coreId, type, cpus: []});
            this._cores.get(coreId).cpus.push(cpu);
        }
    }

    _discoverSensors() {
        this._coreTempPath = new Map();
        this._packageTempPath = null;
        if (!this._coretemp)
            return;
        for (const f of listDir(this._coretemp)) {
            const m = /^temp(\d+)_label$/.exec(f);
            if (!m)
                continue;
            const label = readText(`${this._coretemp}/${f}`)?.trim() ?? '';
            const input = `${this._coretemp}/temp${m[1]}_input`;
            const core = /^Core (\d+)$/.exec(label);
            if (core)
                this._coreTempPath.set(parseInt(core[1], 10), input);
            else if (/^(Package id 0|Tctl|Tdie)$/.test(label))
                this._packageTempPath = input;
        }
        // AMD k10temp has no per-core sensors; temp1 is Tctl without a label on some kernels.
        if (!this._packageTempPath && listDir(this._coretemp).includes('temp1_input'))
            this._packageTempPath = `${this._coretemp}/temp1_input`;
    }

    _temp(path) {
        if (!path)
            return null;
        const v = readInt(path);
        return v === null ? null : v / 1000;
    }

    update() {
        const text = readText('/proc/stat');
        const cur = text ? parseProcStat(text) : null;
        const usage = cur ? cpuUsage(this._prev, cur) : {total: 0, perCpu: new Map()};
        if (cur)
            this._prev = cur;

        const typeOrder = {P: 0, E: 1, LP: 2, '': 0};
        const cores = [...this._cores.values()].map(c => {
            const us = c.cpus.map(cpu => usage.perCpu.get(cpu) ?? 0);
            const freqs = c.cpus.map(cpu => readInt(`/sys/devices/system/cpu/cpu${cpu}/cpufreq/scaling_cur_freq`))
                .filter(f => f !== null);
            return {
                coreId: c.coreId,
                type: c.type,
                threads: c.cpus.length,
                temp: this._temp(this._coreTempPath.get(c.coreId)),
                usage: us.reduce((a, b) => a + b, 0) / us.length,
                freqMHz: freqs.length ? Math.max(...freqs) / 1000 : null,
            };
        }).sort((a, b) => typeOrder[a.type] - typeOrder[b.type] || a.coreId - b.coreId);

        let packageTemp = this._temp(this._packageTempPath);
        if (packageTemp === null) {
            const temps = cores.map(c => c.temp).filter(t => t !== null);
            packageTemp = temps.length ? Math.max(...temps) : null;
        }

        return {total: usage.total, packageTemp, cores};
    }
}

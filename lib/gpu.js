// GPU stats: NVIDIA via nvidia-smi (only while the card is awake), Intel/AMD via sysfs.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {readText, readInt, listDir} from './sysfs.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const num = s => {
    const n = parseFloat(s);
    return Number.isNaN(n) ? null : n;
};

export function parseNvidiaCsv(line) {
    const f = line.split(',').map(s => s.trim());
    if (f.length < 6)
        return null;
    return {name: f[0], temp: num(f[1]), util: num(f[2]), memUsed: num(f[3]), memTotal: num(f[4]), power: num(f[5])};
}

const VENDORS = {'0x10de': 'nvidia', '0x8086': 'intel', '0x1002': 'amd'};

function hwmonTemp(devPath) {
    for (const h of listDir(`${devPath}/hwmon`)) {
        const v = readInt(`${devPath}/hwmon/${h}/temp1_input`);
        if (v !== null)
            return v / 1000;
    }
    return null;
}

export class GpuMonitor {
    constructor() {
        this._nvidiaSmi = GLib.find_program_in_path('nvidia-smi');
        this._busy = false;
        this._lastNvidia = null;
        this._gpus = [];
        for (const card of listDir('/sys/class/drm')) {
            if (!/^card\d+$/.test(card))
                continue;
            const dev = `/sys/class/drm/${card}/device`;
            const vendor = VENDORS[readText(`${dev}/vendor`)?.trim()];
            if (!vendor)
                continue;
            const pci = GLib.path_get_basename(GLib.file_read_link(dev) ?? dev);
            if (this._gpus.some(g => g.pci === pci))
                continue;
            this._gpus.push({vendor, dev, pci});
        }
        const rank = {nvidia: 0, amd: 1, intel: 2};
        this._gpus.sort((a, b) => rank[a.vendor] - rank[b.vendor]);
    }

    async _queryNvidia() {
        const proc = Gio.Subprocess.new(
            [this._nvidiaSmi, '--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw',
                '--format=csv,noheader,nounits'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const [stdout] = await proc.communicate_utf8_async(null, null);
        return stdout ? parseNvidiaCsv(stdout.split('\n')[0]) : null;
    }

    async update() {
        const out = [];
        for (const g of this._gpus) {
            if (g.vendor === 'nvidia') {
                const status = readText(`${g.dev}/power/runtime_status`)?.trim();
                if (status && status !== 'active') {
                    out.push({vendor: 'nvidia', name: this._lastNvidia?.name ?? 'NVIDIA GPU', state: 'sleeping'});
                    continue;
                }
                if (!this._nvidiaSmi) {
                    out.push({vendor: 'nvidia', name: 'NVIDIA GPU', state: 'na', temp: hwmonTemp(g.dev)});
                    continue;
                }
                let s = null;
                if (!this._busy) {
                    this._busy = true;
                    try {
                        s = await this._queryNvidia();
                    } catch {
                        s = null;
                    } finally {
                        this._busy = false;
                    }
                }
                if (s)
                    this._lastNvidia = s;
                const v = s ?? this._lastNvidia;
                out.push(v ? {vendor: 'nvidia', state: 'ok', ...v} : {vendor: 'nvidia', name: 'NVIDIA GPU', state: 'na'});
            } else if (g.vendor === 'amd') {
                out.push({
                    vendor: 'amd', name: 'AMD GPU', state: 'ok',
                    temp: hwmonTemp(g.dev),
                    util: readInt(`${g.dev}/gpu_busy_percent`),
                    memUsed: (readInt(`${g.dev}/mem_info_vram_used`) ?? 0) / 1048576 || null,
                    memTotal: (readInt(`${g.dev}/mem_info_vram_total`) ?? 0) / 1048576 || null,
                });
            } else {
                // Intel i915 exposes no temperature or utilisation without root; show frequency instead.
                const card = g.dev.replace(/\/device$/, '');
                const cur = readInt(`${card}/gt/gt0/rps_act_freq_mhz`) ?? readInt(`${card}/gt_act_freq_mhz`);
                const max = readInt(`${card}/gt/gt0/rps_max_freq_mhz`) ?? readInt(`${card}/gt_max_freq_mhz`);
                out.push({vendor: 'intel', name: 'Intel GPU', state: 'ok', temp: hwmonTemp(g.dev), freqMHz: cur, maxFreqMHz: max});
            }
        }
        return out;
    }
}

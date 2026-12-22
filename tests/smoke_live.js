// Run: gjs -m tests/smoke_live.js  — prints real readings from this machine.
import GLib from 'gi://GLib';
import {CpuMonitor} from '../lib/cpu.js';
import {NetMonitor} from '../lib/net.js';
import {GpuMonitor} from '../lib/gpu.js';

const cpu = new CpuMonitor(), net = new NetMonitor(), gpu = new GpuMonitor();
cpu.update(); net.update(0);
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
    const c = cpu.update();
    print(`CPU total ${c.total.toFixed(1)}% pkg ${c.packageTemp}°`);
    for (const k of c.cores) print(`  ${k.type.padEnd(2)} Core ${k.coreId} t=${k.threads} ${k.temp}° ${k.usage.toFixed(0)}% ${k.freqMHz}MHz`);
    for (const r of net.update(1).rows.filter(r => r.up)) print(`  ${r.name} [${r.kind}] ↓${r.rxSpeed} ↑${r.txSpeed}`);
    gpu.update().then(g => { print(JSON.stringify(g)); loop.quit(); });
    return GLib.SOURCE_REMOVE;
});
loop.run();

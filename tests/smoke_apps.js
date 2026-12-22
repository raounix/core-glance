// Run: PATH=<dir with fake or real nethogs>:$PATH gjs -m tests/smoke_apps.js
import GLib from 'gi://GLib';
import {AppTracker} from '../lib/apps.js';
import {UsageStore} from '../lib/usage.js';

const dir = GLib.dir_make_tmp('smx-apps-XXXXXX');
const store = new UsageStore(`${dir}/apps.json`);
const t = new AppTracker(store);
t.setDevices(ARGV.length ? ARGV : ['wlo1'], 1);
const loop = new GLib.MainLoop(null, false);
let n = 0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    const s = t.snapshot();
    print(`t=${++n}s state=${s.state} msg=${s.message} ` +
        s.rows.map(r => `${r.name}${r.vpn ? '[vpn]' : ''} ↓${Math.round(r.rxSpeed)} ↑${Math.round(r.txSpeed)} ` +
            `today↓${store.get(r.name).dayRx}`).join(' | '));
    if (n >= 6) {
        t.stop();
        loop.quit();
        return GLib.SOURCE_REMOVE;
    }
    return GLib.SOURCE_CONTINUE;
});
loop.run();

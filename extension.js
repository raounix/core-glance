import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CpuMonitor} from './lib/cpu.js';
import {GpuMonitor} from './lib/gpu.js';
import {NetMonitor} from './lib/net.js';
import {UsageStore} from './lib/usage.js';
import {SystemMonitor} from './lib/system.js';
import {AppTracker} from './lib/apps.js';
import {fmtBytes, fmtSpeed, fmtSpeedShort, fmtTemp, fmtPercent, tempLevel, matchesAny,
    fmtDuration, isLightColor} from './lib/format.js';

const SAVE_EVERY_SEC = 60;
const PANEL_NET_KINDS = new Set(['Wi-Fi', 'LAN', 'Mobile']);
const APP_NET_KINDS = new Set(['Wi-Fi', 'LAN', 'Mobile', 'VPN']);
const APPS_MAX_ROWS = 15;
const SETCAP_CMD = 'sudo setcap cap_net_admin,cap_net_raw+ep "$(readlink -f /usr/sbin/nethogs)"';
const APP_COMMAND = {
    missing: `sudo apt install -y nethogs && ${SETCAP_CMD}`,
    noperm: SETCAP_CMD,
};
const APP_STATUS = {
    missing: 'nethogs is not installed. Copy the command below and run it in a terminal, then reopen this menu (it retries every minute).',
    noperm: 'nethogs needs permission to capture traffic. Run this once in a terminal (again after nethogs is upgraded):',
    starting: 'Starting nethogs…',
    off: 'Per-app tracking is turned off in Settings.',
    nodev: 'No active network interface.',
};

function label(text, cls = '') {
    return new St.Label({text, style_class: cls, y_align: Clutter.ActorAlign.CENTER});
}

function setTemp(lbl, c) {
    lbl.text = fmtTemp(c);
    lbl.style_class = `smx-temp smx-${tempLevel(c)}`;
}

// A small horizontal bar showing 0–100 %.
const UsageBar = GObject.registerClass(
class UsageBar extends St.Widget {
    _init() {
        super._init({style_class: 'smx-bar', y_align: Clutter.ActorAlign.CENTER});
        this._fill = new St.Widget({style_class: 'smx-bar-fill'});
        this.add_child(this._fill);
        this._value = 0;
        this.connect('notify::width', () => this._sync());
    }

    setValue(p) {
        this._value = Math.max(0, Math.min(100, p ?? 0));
        this._fill.style_class = `smx-bar-fill smx-${this._value >= 85 ? 'hot' : this._value >= 60 ? 'warm' : 'ok'}-bg`;
        this._sync();
    }

    _sync() {
        this._fill.set_size(Math.round(this.width * this._value / 100), this.height);
    }
});

// True when the actor sits on a light background (its inherited text colour is dark).
function onLightBackground(actor) {
    if (!actor.get_stage())
        return null;
    try {
        const c = actor.get_theme_node().get_foreground_color();
        return !isLightColor(c.red, c.green, c.blue);
    } catch {
        return null;
    }
}

function applyScheme(actor) {
    const light = onLightBackground(actor);
    if (light === true)
        actor.add_style_class_name('smx-light');
    else if (light === false)
        actor.remove_style_class_name('smx-light');
}

// Two stacked labels: download (green) on top, upload (red) below.
function downUp(cls) {
    const box = new St.BoxLayout({vertical: true, style_class: cls, y_align: Clutter.ActorAlign.CENTER});
    const down = label('', 'smx-down');
    const up = label('', 'smx-up');
    box.add_child(down);
    box.add_child(up);
    return {box, set: (d, u) => {
        down.text = `↓ ${d}`;
        up.text = `↑ ${u}`;
    }};
}

function sectionHeader(title) {
    const box = new St.BoxLayout({style_class: 'smx-header'});
    const t = label(title, 'smx-header-title');
    const right = label('', 'smx-header-info');
    right.x_expand = true;
    right.x_align = Clutter.ActorAlign.END;
    box.add_child(t);
    box.add_child(right);
    return {box, right};
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.0, 'CoreGlance');
        this._ext = ext;
        this._settings = ext.getSettings();

        // ---------- panel ----------
        const panelBox = new St.BoxLayout({style_class: 'smx-panel'});
        this._pCpu = new St.BoxLayout({style_class: 'smx-panel-seg'});
        this._pCpuUse = label('—', 'smx-panel-val');
        this._pCpuTemp = label('—', 'smx-temp');
        this._pCpu.add_child(label('C', 'smx-panel-key'));
        this._pCpu.add_child(this._pCpuUse);
        this._pCpu.add_child(this._pCpuTemp);

        this._pGpu = new St.BoxLayout({style_class: 'smx-panel-seg'});
        this._pGpuUse = label('—', 'smx-panel-val');
        this._pGpuTemp = label('', 'smx-temp');
        this._pGpu.add_child(label('G', 'smx-panel-key'));
        this._pGpu.add_child(this._pGpuUse);
        this._pGpu.add_child(this._pGpuTemp);

        this._pNet = new St.BoxLayout({style_class: 'smx-panel-seg'});
        this._pNetDown = label('↓—', 'smx-panel-val smx-net-val smx-down');
        this._pNetUp = label('↑—', 'smx-panel-val smx-net-val smx-up');
        this._pNet.add_child(this._pNetDown);
        this._pNet.add_child(this._pNetUp);

        panelBox.add_child(this._pCpu);
        panelBox.add_child(this._pGpu);
        panelBox.add_child(this._pNet);
        this.add_child(panelBox);
        this._panelBox = panelBox;

        // ---------- menu ----------
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'smx-item'});
        this._content = new St.BoxLayout({vertical: true, style_class: 'smx-content', x_expand: true});
        // Scrollable so the menu never grows past the screen (e.g. with the Apps list open).
        this._scroll = new St.ScrollView({
            style_class: 'smx-scroll', x_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        this._scroll.set_child(this._content);
        item.add_child(this._scroll);
        this.menu.addMenuItem(item);

        const cpuH = sectionHeader('CPU');
        this._cpuInfo = cpuH.right;
        this._content.add_child(cpuH.box);
        this._cpuSub = label('', 'smx-dim smx-sub');
        this._content.add_child(this._cpuSub);
        this._coreGrid = new St.BoxLayout({vertical: true, style_class: 'smx-rows'});
        this._content.add_child(this._coreGrid);
        this._coreRows = new Map();

        const sysH = sectionHeader('Memory');
        this._sysInfo = sysH.right;
        this._content.add_child(sysH.box);
        this._memRows = {};
        const memBox = new St.BoxLayout({vertical: true, style_class: 'smx-rows'});
        for (const [key, title] of [['ram', 'RAM'], ['swap', 'Swap']]) {
            const box = new St.BoxLayout({style_class: 'smx-row'});
            const name = label(title, 'smx-c-mname');
            const bar = new UsageBar();
            bar.add_style_class_name('smx-bar-wide');
            const pct = label('', 'smx-c-pct');
            const val = label('', 'smx-dim smx-c-mval');
            for (const w of [name, bar, pct, val])
                box.add_child(w);
            memBox.add_child(box);
            this._memRows[key] = {bar, pct, val};
        }
        this._content.add_child(memBox);

        const gpuH = sectionHeader('GPU');
        this._content.add_child(gpuH.box);
        this._gpuBox = new St.BoxLayout({vertical: true, style_class: 'smx-rows'});
        this._content.add_child(this._gpuBox);
        this._gpuKey = '';

        const netH = sectionHeader('Network');
        this._content.add_child(netH.box);
        const netHead = new St.BoxLayout({style_class: 'smx-row smx-net-head'});
        for (const [t, c] of [['Interface', 'smx-c-iface'], ['Speed', 'smx-c-speed'],
            ['Today', 'smx-c-usage'], ['This month', 'smx-c-usage']])
            netHead.add_child(label(t, `smx-dim ${c}`));
        this._content.add_child(netHead);
        this._netBox = new St.BoxLayout({vertical: true, style_class: 'smx-rows'});
        this._content.add_child(this._netBox);
        this._netRows = new Map();
        this._netKey = '';

        this._appsExpanded = false;
        this._appsToggle = new St.Button({
            style_class: 'smx-apps-toggle', can_focus: true, x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });
        const toggleBox = new St.BoxLayout({style_class: 'smx-apps-toggle-box'});
        this._appsArrow = label('▸', 'smx-apps-arrow');
        toggleBox.add_child(this._appsArrow);
        toggleBox.add_child(label('Apps — network usage per program', 'smx-apps-title'));
        this._appsSummary = label('', 'smx-dim');
        this._appsSummary.x_expand = true;
        this._appsSummary.x_align = Clutter.ActorAlign.END;
        toggleBox.add_child(this._appsSummary);
        this._appsToggle.set_child(toggleBox);
        this._appsToggle.connect('clicked', () => {
            this._appsExpanded = !this._appsExpanded;
            this._renderApps();
            if (this._appsExpanded)
                this._scrollToApps();
        });
        this._content.add_child(this._appsToggle);
        this._appsBox = new St.BoxLayout({vertical: true, style_class: 'smx-rows smx-apps', visible: false});
        this._content.add_child(this._appsBox);
        this._appsStatus = label('', 'smx-dim smx-apps-status');
        this._appsStatus.clutter_text.line_wrap = true;
        this._appsStatus.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE
        this._appsBox.add_child(this._appsStatus);
        const cmdRow = new St.BoxLayout({style_class: 'smx-cmd-row'});
        this._appsCmd = label('', 'smx-cmd');
        this._appsCmd.clutter_text.line_wrap = true;
        this._appsCmd.clutter_text.ellipsize = 0;
        this._appsCmd.x_expand = true;
        const copyBtn = new St.Button({style_class: 'smx-copy', label: 'Copy command', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER});
        copyBtn.connect('clicked', () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, this._appsCmd.text);
            copyBtn.label = 'Copied ✓';
            GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                if (!this._destroyed)
                    copyBtn.label = 'Copy command';
                return GLib.SOURCE_REMOVE;
            });
        });
        cmdRow.add_child(this._appsCmd);
        cmdRow.add_child(copyBtn);
        this._appsCmdRow = cmdRow;
        this._appsBox.add_child(cmdRow);
        this._appsHead = new St.BoxLayout({style_class: 'smx-row smx-net-head'});
        for (const [t, c] of [['Program', 'smx-c-iface'], ['Speed', 'smx-c-speed'],
            ['Today', 'smx-c-usage'], ['This month', 'smx-c-usage']])
            this._appsHead.add_child(label(t, `smx-dim ${c}`));
        this._appsBox.add_child(this._appsHead);
        this._appsList = new St.BoxLayout({vertical: true, style_class: 'smx-rows'});
        this._appsBox.add_child(this._appsList);
        this._appRows = new Map();
        this._appsKey = '';

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const reset = new PopupMenu.PopupMenuItem('Reset data usage (all interfaces and apps)');
        reset.connect('activate', () => {
            this._usage.reset();
            this._usage.save();
            this._appUsage.reset();
            this._appUsage.save();
            this._appsKey = '';
            this._renderMenu();
        });
        this.menu.addMenuItem(reset);
        const prefs = new PopupMenu.PopupMenuItem('Settings');
        prefs.connect('activate', () => ext.openPreferences());
        this.menu.addMenuItem(prefs);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._fitToScreen();
                applyScheme(this._content);
                this._renderMenu();
            }
        });

        // ---------- data ----------
        this._cpu = new CpuMonitor();
        this._gpu = new GpuMonitor();
        this._net = new NetMonitor();
        this._sys = new SystemMonitor();
        this._sysData = this._sys.update();
        this._usage = new UsageStore(GLib.build_filenamev([GLib.get_user_data_dir(), 'core-glance', 'usage.json']));
        this._usage.load();
        this._appUsage = new UsageStore(GLib.build_filenamev([GLib.get_user_data_dir(), 'core-glance', 'app-usage.json']));
        this._appUsage.load();
        this._apps = new AppTracker(this._appUsage);
        this._lastTick = GLib.get_monotonic_time();
        this._lastSave = this._lastTick;
        this._cpuData = this._cpu.update();
        this._net.update(0);
        this._netData = [];
        this._gpuData = [];

        this._settingsIds = [
            'changed::show-cpu', 'changed::show-gpu', 'changed::show-net',
            'changed::hidden-interfaces', 'changed::panel-interface', 'changed::track-apps',
        ].map(sig => this._settings.connect(sig, () => {
            this._netKey = '';
            this._renderPanel();
        }));
        this._settingsIds.push(this._settings.connect('changed::refresh-interval', () => this._startTimer()));

        this._startTimer();
        this._tick();
    }

    _startTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_uint('refresh-interval'), () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _tick() {
        const now = GLib.get_monotonic_time();
        const dt = (now - this._lastTick) / 1e6;
        this._lastTick = now;

        this._cpuData = this._cpu.update();
        this._sysData = this._sys.update();
        const {rows, deltas} = this._net.update(dt);
        this._netData = rows;
        const date = new Date();
        for (const [name, d] of deltas) {
            if (name !== 'lo')
                this._usage.add(name, d.drx, d.dtx, date);
        }
        this._updateAppTracker();
        if ((now - this._lastSave) / 1e6 >= SAVE_EVERY_SEC) {
            this._usage.save();
            this._appUsage.save();
            this._lastSave = now;
        }

        this._renderPanel();
        if (this.menu.isOpen)
            this._renderMenu();

        this._gpu.update().then(g => {
            if (this._destroyed)
                return;
            this._gpuData = g;
            this._renderPanel();
            if (this.menu.isOpen)
                this._renderGpu();
        }).catch(e => console.warn(`core-glance: gpu: ${e.message}`));
    }

    _updateAppTracker() {
        if (!this._settings.get_boolean('track-apps')) {
            if (this._apps.snapshot().state !== 'off')
                this._apps.stop();
            return;
        }
        const devices = this._netData.filter(r => r.up && APP_NET_KINDS.has(r.kind)).map(r => r.name);
        this._apps.setDevices(devices, this._settings.get_uint('refresh-interval'));
    }

    _visibleNet() {
        const hidden = this._settings.get_string('hidden-interfaces');
        return this._netData.filter(r => !matchesAny(hidden, r.name));
    }

    _renderPanel() {
        const s = this._settings;
        applyScheme(this._panelBox);
        this._pCpu.visible = s.get_boolean('show-cpu');
        this._pGpu.visible = s.get_boolean('show-gpu') && this._gpuData.length > 0;
        this._pNet.visible = s.get_boolean('show-net');

        const c = this._cpuData;
        this._pCpuUse.text = fmtPercent(c.total);
        setTemp(this._pCpuTemp, c.packageTemp);

        const g = this._gpuData[0];
        if (g) {
            if (g.state === 'sleeping') {
                this._pGpuUse.text = 'zz';
                this._pGpuTemp.text = '';
            } else {
                this._pGpuUse.text = g.util !== undefined ? fmtPercent(g.util) : '';
                if (g.temp !== null && g.temp !== undefined)
                    setTemp(this._pGpuTemp, g.temp);
                else
                    this._pGpuTemp.text = '';
            }
        }

        const want = s.get_string('panel-interface');
        let rx = 0, tx = 0;
        for (const r of this._netData) {
            if (want === 'auto' ? r.up && PANEL_NET_KINDS.has(r.kind) : r.name === want) {
                rx += r.rxSpeed;
                tx += r.txSpeed;
            }
        }
        this._pNetDown.text = `↓${fmtSpeedShort(rx)}`;
        this._pNetUp.text = `↑${fmtSpeedShort(tx)}`;
    }

    _renderMenu() {
        this._renderCpu();
        this._renderMemory();
        this._renderGpu();
        this._renderNet();
        this._renderApps();
    }

    _fitToScreen() {
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        // leave room for the menu's own padding and the Reset / Settings items
        this._scroll.style = `max-height: ${Math.max(300, area.height - 170)}px;`;
    }

    _scrollToApps() {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            const adj = this._scroll.vadjustment;
            const [, y] = this._appsToggle.get_position();
            adj.value = Math.min(y, adj.upper - adj.page_size);
            return GLib.SOURCE_REMOVE;
        });
    }

    _renderApps() {
        const snap = this._apps.snapshot();
        this._appsArrow.text = this._appsExpanded ? '▾' : '▸';
        this._appsBox.visible = this._appsExpanded;

        const date = new Date();
        const speeds = new Map(snap.rows.map(r => [r.name, r]));
        const names = new Set([...this._appUsage.names(), ...speeds.keys()]);
        const rows = [...names].map(name => {
            const u = this._appUsage.get(name, date);
            const sp = speeds.get(name);
            return {name, u, rxSpeed: sp?.rxSpeed ?? 0, txSpeed: sp?.txSpeed ?? 0,
                vpn: sp?.vpn ?? /throne|v2ray|xray|sing-?box|openvpn|wireguard|clash|hiddify|nekoray|tailscale/i.test(name),
                score: u.dayRx + u.dayTx, live: (sp?.rxSpeed ?? 0) + (sp?.txSpeed ?? 0)};
        }).filter(r => r.score > 0 || r.live > 0)
            .sort((a, b) => (b.live > 0) - (a.live > 0) || b.score - a.score || b.live - a.live);

        const liveCount = rows.filter(r => r.live > 0 && !r.name.startsWith('unknown')).length;
        this._appsSummary.text = snap.state === 'ok' ? `${liveCount} active` : (snap.state === 'starting' ? '…' : 'setup needed');
        if (!this._appsExpanded)
            return;

        const status = APP_STATUS[snap.state] ?? (snap.state === 'error' ? `nethogs error: ${snap.message}` : '');
        const note = rows.some(r => r.vpn)
            ? 'Traffic through the VPN is counted on each program; the VPN client row is the same data again (encrypted).'
            : '';
        this._appsStatus.text = [status, note].filter(Boolean).join('\n');
        this._appsStatus.visible = this._appsStatus.text !== '';
        this._appsCmd.text = APP_COMMAND[snap.state] ?? '';
        this._appsCmdRow.visible = this._appsCmd.text !== '';
        this._appsHead.visible = rows.length > 0;

        const shown = rows.slice(0, APPS_MAX_ROWS);
        const key = shown.map(r => r.name).join('|');
        if (key !== this._appsKey) {
            this._appsList.destroy_all_children();
            this._appRows.clear();
            for (const r of shown) {
                const box = new St.BoxLayout({style_class: 'smx-row'});
                const id = new St.BoxLayout({style_class: 'smx-c-iface', vertical: true});
                const pretty = r.name.startsWith('unknown') ? `Other (${r.name.split(' ')[1]})` : r.name;
                const name = label(pretty, 'smx-iface-name');
                name.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
                id.add_child(name);
                const kind = r.vpn ? 'VPN client' : (r.name.startsWith('unknown') ? 'not matched to a program' : '');
                if (kind)
                    id.add_child(label(kind, 'smx-dim smx-iface-kind'));
                const speed = downUp('smx-c-speed');
                const today = downUp('smx-c-usage');
                const month = downUp('smx-c-usage');
                for (const w of [id, speed.box, today.box, month.box])
                    box.add_child(w);
                this._appsList.add_child(box);
                this._appRows.set(r.name, {speed, today, month});
            }
            this._appsKey = key;
        }
        for (const r of shown) {
            const w = this._appRows.get(r.name);
            w.speed.set(fmtSpeed(r.rxSpeed), fmtSpeed(r.txSpeed));
            w.today.set(fmtBytes(r.u.dayRx), fmtBytes(r.u.dayTx));
            w.month.set(fmtBytes(r.u.monthRx), fmtBytes(r.u.monthTx));
        }
    }

    _renderCpu() {
        const c = this._cpuData;
        const temps = c.cores.map(k => k.temp).filter(t => t !== null);
        const maxTemp = temps.length ? Math.max(...temps) : null;
        const hottest = c.cores.find(k => k.temp === maxTemp);
        this._cpuInfo.text = `Total ${fmtPercent(c.total)}   Package ${fmtTemp(c.packageTemp)}`;
        this._cpuInfo.style_class = `smx-header-info smx-${tempLevel(c.packageTemp)}`;
        const threads = c.cores.reduce((a, k) => a + k.threads, 0);
        const counts = ['P', 'E', 'LP'].map(t => [t, c.cores.filter(k => k.type === t).length])
            .filter(([, n]) => n).map(([t, n]) => `${n}${t}`).join(' + ');
        const load = this._sysData.load.map(l => l.toFixed(2)).join(' ');
        this._cpuSub.text = `${c.cores.length} cores${counts ? ` (${counts})` : ''} · ${threads} threads · ` +
            `hottest ${hottest ? `Core ${hottest.coreId} ${fmtTemp(maxTemp)}` : '—'} · load ${load}`;
        for (const core of c.cores) {
            let row = this._coreRows.get(core.coreId);
            if (!row) {
                const box = new St.BoxLayout({style_class: 'smx-row'});
                const type = label(core.type || '', `smx-badge smx-badge-${(core.type || 'x').toLowerCase()}`);
                const name = label(`Core ${core.coreId}${core.threads > 1 ? ` ·${core.threads}T` : ''}`, 'smx-c-name');
                const temp = label('—', 'smx-temp');
                temp.add_style_class_name('smx-c-temp');
                const bar = new UsageBar();
                const use = label('—', 'smx-c-pct');
                const freq = label('—', 'smx-dim smx-c-freq');
                for (const w of [type, name, temp, bar, use, freq])
                    box.add_child(w);
                this._coreGrid.add_child(box);
                row = {temp, bar, use, freq, name};
                this._coreRows.set(core.coreId, row);
            }
            setTemp(row.temp, core.temp);
            row.temp.add_style_class_name('smx-c-temp');
            row.bar.setValue(core.usage);
            row.use.text = fmtPercent(core.usage);
            row.freq.text = core.freqMHz ? `${(core.freqMHz / 1000).toFixed(1)} GHz` : '—';
            if (core === hottest)
                row.name.add_style_class_name('smx-hottest');
            else
                row.name.remove_style_class_name('smx-hottest');
        }
    }

    _renderMemory() {
        const m = this._sysData;
        this._sysInfo.text = `Uptime ${fmtDuration(m.uptime)}`;
        const set = (row, used, total) => {
            const p = total ? 100 * used / total : 0;
            row.bar.setValue(p);
            row.pct.text = total ? fmtPercent(p) : '—';
            row.val.text = total ? `${fmtBytes(used)} / ${fmtBytes(total)}` : 'none';
        };
        set(this._memRows.ram, m.memUsed, m.memTotal);
        set(this._memRows.swap, m.swapUsed, m.swapTotal);
    }

    _renderGpu() {
        const key = this._gpuData.map(g => `${g.vendor}:${g.state}`).join('|');
        if (key !== this._gpuKey) {
            this._gpuBox.destroy_all_children();
            this._gpuRows = this._gpuData.map(() => {
                const box = new St.BoxLayout({style_class: 'smx-row'});
                const name = label('', 'smx-c-gname');
                const temp = label('', 'smx-temp');
                temp.add_style_class_name('smx-c-temp');
                const bar = new UsageBar();
                const use = label('', 'smx-c-pct');
                const extra = label('', 'smx-dim smx-c-gextra');
                for (const w of [name, temp, bar, use, extra])
                    box.add_child(w);
                this._gpuBox.add_child(box);
                return {name, temp, bar, use, extra};
            });
            if (!this._gpuData.length)
                this._gpuBox.add_child(label('No GPU found', 'smx-dim'));
            this._gpuKey = key;
        }
        this._gpuData.forEach((g, i) => {
            const r = this._gpuRows[i];
            r.name.text = g.name.replace(/^NVIDIA GeForce /, '').replace(/ Laptop GPU$/, '');
            if (g.state === 'sleeping') {
                r.temp.text = '';
                r.bar.visible = false;
                r.use.text = '';
                r.extra.text = 'sleeping (not woken to save battery)';
                return;
            }
            setTemp(r.temp, g.temp ?? null);
            r.temp.add_style_class_name('smx-c-temp');
            const hasUtil = g.util !== undefined && g.util !== null;
            r.bar.visible = hasUtil;
            r.bar.setValue(g.util);
            r.use.text = hasUtil ? fmtPercent(g.util) : '';
            const parts = [];
            if (g.memTotal)
                parts.push(`VRAM ${Math.round(g.memUsed)}/${Math.round(g.memTotal)} MB`);
            if (g.power !== null && g.power !== undefined)
                parts.push(`${g.power.toFixed(1)} W`);
            if (g.freqMHz)
                parts.push(`${g.freqMHz}/${g.maxFreqMHz} MHz`);
            if (g.vendor === 'intel' && g.temp === null)
                parts.push('no temp sensor');
            if (g.state === 'na')
                parts.push('nvidia-smi unavailable');
            r.extra.text = parts.join('   ');
        });
    }

    _renderNet() {
        const rows = this._visibleNet();
        const key = rows.map(r => r.name).join('|');
        if (key !== this._netKey) {
            this._netBox.destroy_all_children();
            this._netRows.clear();
            for (const r of rows) {
                const box = new St.BoxLayout({style_class: 'smx-row'});
                const iface = new St.BoxLayout({style_class: 'smx-c-iface', vertical: true});
                const name = label(r.name, 'smx-iface-name');
                const kind = label(r.kind, 'smx-dim smx-iface-kind');
                iface.add_child(name);
                iface.add_child(kind);
                const speed = downUp('smx-c-speed');
                const down = label('down', 'smx-dim smx-c-speed');
                const today = downUp('smx-c-usage');
                const month = downUp('smx-c-usage');
                const resetBtn = new St.Button({
                    style_class: 'smx-reset', label: '⟲', can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                resetBtn.connect('clicked', () => {
                    this._usage.reset(r.name);
                    this._usage.save();
                    this._renderNet();
                });
                for (const w of [iface, speed.box, down, today.box, month.box, resetBtn])
                    box.add_child(w);
                this._netBox.add_child(box);
                this._netRows.set(r.name, {box, speed, down, today, month});
            }
            if (!rows.length)
                this._netBox.add_child(label('No interfaces (check hidden list in Settings)', 'smx-dim'));
            this._netKey = key;
        }
        const date = new Date();
        for (const r of rows) {
            const w = this._netRows.get(r.name);
            const u = this._usage.get(r.name, date);
            w.box.opacity = r.up ? 255 : 140;
            w.speed.box.visible = r.up;
            w.down.visible = !r.up;
            w.speed.set(fmtSpeed(r.rxSpeed), fmtSpeed(r.txSpeed));
            w.today.set(fmtBytes(u.dayRx), fmtBytes(u.dayTx));
            w.month.set(fmtBytes(u.monthRx), fmtBytes(u.monthTx));
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = null;
        }
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = [];
        this._usage?.save();
        this._apps?.stop();
        this._appUsage?.save();
        super.destroy();
    }
});

export default class SystemMonitorExtension extends Extension {
    enable() {
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}

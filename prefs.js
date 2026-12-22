import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class SystemMonitorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const panel = new Adw.PreferencesGroup({title: 'Top bar'});
        page.add(panel);
        for (const [key, title] of [['show-cpu', 'Show CPU usage and temperature'],
            ['show-gpu', 'Show GPU usage and temperature'], ['show-net', 'Show network speed']]) {
            const row = new Adw.SwitchRow({title});
            s.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            panel.add(row);
        }
        const ifRow = new Adw.EntryRow({title: "Panel interface ('auto' = Wi-Fi + LAN + Mobile)"});
        s.bind('panel-interface', ifRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        panel.add(ifRow);

        const general = new Adw.PreferencesGroup({title: 'General'});
        page.add(general);
        const refresh = new Adw.SpinRow({
            title: 'Refresh interval (seconds)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 10, step_increment: 1}),
        });
        s.bind('refresh-interval', refresh, 'value', Gio.SettingsBindFlags.DEFAULT);
        general.add(refresh);
        const hidden = new Adw.EntryRow({title: 'Hidden interfaces (comma-separated, * wildcard)'});
        s.bind('hidden-interfaces', hidden, 'text', Gio.SettingsBindFlags.DEFAULT);
        general.add(hidden);
        const apps = new Adw.SwitchRow({
            title: 'Per-app network usage',
            subtitle: 'Runs nethogs in the background (needs: sudo setcap cap_net_admin,cap_net_raw+ep /usr/sbin/nethogs)',
        });
        s.bind('track-apps', apps, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(apps);
    }
}

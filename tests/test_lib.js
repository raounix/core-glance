// Run: gjs -m tests/test_lib.js
import GLib from 'gi://GLib';
import System from 'system';
import {fmtBytes, fmtSpeed, fmtSpeedShort, tempLevel, globMatch, fmtDuration, isLightColor} from '../lib/format.js';
import {parseMeminfo, parseLoadavg, parseUptime} from '../lib/system.js';
import {parseNethogsLine, appName, AppAccounting, isVpnClient, classifyNethogsError} from '../lib/apps.js';
import {parseProcStat, cpuUsage} from '../lib/cpu.js';
import {parseNetDev, interfaceKind} from '../lib/net.js';
import {UsageStore} from '../lib/usage.js';
import {parseNvidiaCsv} from '../lib/gpu.js';

let failed = 0, passed = 0;
function eq(actual, expected, name) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { passed++; } else { failed++; print(`FAIL ${name}: got ${a}, want ${e}`); }
}

// format
eq(fmtBytes(1536), '1.5 KB', 'fmtBytes KB');
eq(fmtBytes(0), '0 B', 'fmtBytes 0');
eq(fmtBytes(5 * 1024 ** 3), '5.0 GB', 'fmtBytes GB');
eq(fmtSpeed(1024 * 1024 * 1.2), '1.2 MB/s', 'fmtSpeed');
eq(fmtSpeedShort(1024 * 1024 * 1.25), '1.3M', 'short MB');
eq(fmtSpeedShort(80 * 1024), '80K', 'short KB');
eq(fmtSpeedShort(500), '0K', 'short tiny');
eq(fmtSpeedShort(1024 * 1024 * 15.4), '15M', 'short big');
eq(tempLevel(69.9), 'ok', 'temp ok');
eq(tempLevel(70), 'warm', 'temp warm');
eq(tempLevel(85), 'hot', 'temp hot');
eq(tempLevel(null), 'ok', 'temp null');
eq(globMatch('veth*', 'veth12ab'), true, 'glob star');
eq(globMatch('lo', 'lo'), true, 'glob exact');
eq(globMatch('lo', 'lol'), false, 'glob exact no prefix');
eq(globMatch('br-*', 'wlo1'), false, 'glob no match');

// cpu
const stat1 = `cpu  100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
cpu1 50 0 50 400 0 0 0 0 0 0
intr 1 2 3`;
const stat2 = `cpu  200 0 200 1000 0 0 0 0 0 0
cpu0 150 0 150 400 0 0 0 0 0 0
cpu1 50 0 50 600 0 0 0 0 0 0
intr 1 2 3`;
const s1 = parseProcStat(stat1), s2 = parseProcStat(stat2);
eq(s1.cpus.size, 2, 'procstat cpu count');
eq(s1.total, {idle: 800, total: 1000}, 'procstat total');
const u = cpuUsage(s1, s2);
eq(Math.round(u.total), 50, 'cpu total usage');
eq(Math.round(u.perCpu.get(0)), 100, 'cpu0 usage');
eq(Math.round(u.perCpu.get(1)), 0, 'cpu1 usage');
eq(cpuUsage(null, s2).total, 0, 'cpu usage without prev');

// net
const netdev = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 13476666   19005    0    0    0     0          0         0 13476666   19005    0    0    0     0       0          0
  wlo1: 8718641   16353    0    0    0     0          0         0  9146630   12866    0    0    0     0       0          0`;
const nd = parseNetDev(netdev);
eq(nd.get('wlo1'), {rx: 8718641, tx: 9146630}, 'netdev wlo1');
eq(nd.size, 2, 'netdev size');
eq(interfaceKind('wlo1'), 'Wi-Fi', 'kind wifi');
eq(interfaceKind('enp45s0'), 'LAN', 'kind lan');
eq(interfaceKind('throne-tun'), 'VPN', 'kind vpn');
eq(interfaceKind('wg0'), 'VPN', 'kind wg');
eq(interfaceKind('docker0'), 'Docker', 'kind docker');

// usage store
const dir = GLib.dir_make_tmp('smext-XXXXXX');
const path = `${dir}/usage.json`;
const st = new UsageStore(path);
st.load(); // missing file
st.add('wlo1', 100, 10, new Date(2026, 11, 22, 23, 59));
st.add('wlo1', 50, 5, new Date(2026, 11, 22, 23, 59));
eq(st.get('wlo1', new Date(2026, 11, 22)), {dayRx: 150, dayTx: 15, monthRx: 150, monthTx: 15}, 'usage accumulate');
st.add('wlo1', -500, -500, new Date(2026, 11, 22));
eq(st.get('wlo1', new Date(2026, 11, 22)).dayRx, 150, 'negative delta ignored');
st.add('wlo1', 10, 1, new Date(2026, 11, 23, 0, 1));
eq(st.get('wlo1', new Date(2026, 11, 23)), {dayRx: 10, dayTx: 1, monthRx: 160, monthTx: 16}, 'day rollover keeps month');
eq(st.get('wlo1', new Date(2027, 0, 1)), {dayRx: 0, dayTx: 0, monthRx: 0, monthTx: 0}, 'get after month rollover reads zero');
st.add('wlo1', 7, 7, new Date(2027, 0, 1));
eq(st.get('wlo1', new Date(2027, 0, 1)), {dayRx: 7, dayTx: 7, monthRx: 7, monthTx: 7}, 'month rollover');
st.save();
const st2 = new UsageStore(path);
st2.load();
eq(st2.get('wlo1', new Date(2027, 0, 1)).monthRx, 7, 'persist roundtrip');
eq(st2.names(), ['wlo1'], 'usage names');
st2.reset('wlo1');
eq(st2.get('wlo1', new Date(2027, 0, 1)).monthRx, 0, 'reset one');
GLib.file_set_contents(path, '{not json');
const st3 = new UsageStore(path);
st3.load();
eq(st3.get('wlo1', new Date()).dayRx, 0, 'corrupt json -> empty');
eq(new UsageStore(path).get('nope', new Date()), {dayRx: 0, dayTx: 0, monthRx: 0, monthTx: 0}, 'unknown iface');

// gpu
eq(parseNvidiaCsv('NVIDIA GeForce RTX 4050 Laptop GPU, 52, 1, 12, 6141, 12.09'),
    {name: 'NVIDIA GeForce RTX 4050 Laptop GPU', temp: 52, util: 1, memUsed: 12, memTotal: 6141, power: 12.09}, 'nvidia csv');
eq(parseNvidiaCsv('X, 40, 3, 1, 100, [N/A]').power, null, 'nvidia csv N/A power');
eq(parseNvidiaCsv('garbage'), null, 'nvidia csv garbage');

// system
const meminfo = `MemTotal:       15190676 kB
MemFree:         4419756 kB
MemAvailable:   10091184 kB
Buffers:          123 kB
SwapTotal:       4194300 kB
SwapFree:        4094300 kB`;
eq(parseMeminfo(meminfo), {memTotal: 15190676 * 1024, memUsed: (15190676 - 10091184) * 1024,
    swapTotal: 4194300 * 1024, swapUsed: 100000 * 1024}, 'meminfo');
eq(parseMeminfo('').memTotal, 0, 'meminfo empty');
eq(parseLoadavg('1.28 0.91 0.41 1/1708 18279'), [1.28, 0.91, 0.41], 'loadavg');
eq(parseUptime('12345.67 99999.00'), 12345, 'uptime');
eq(fmtDuration(59), '0m', 'dur <1m');
eq(fmtDuration(3 * 3600 + 12 * 60), '3h 12m', 'dur h m');
eq(fmtDuration(2 * 86400 + 4 * 3600 + 5), '2d 4h', 'dur d h');
eq(isLightColor(255, 255, 255), true, 'white is light');
eq(isLightColor(46, 52, 54), false, 'dark grey not light');

// apps (nethogs trace lines: "argv0[ args]/pid/uid\tsent\trecv", -v 2 = cumulative bytes)
eq(parseNethogsLine('/usr/lib/firefox/firefox -contentproc -isForBrowser/12345/1000\t1024\t2048'),
    {name: 'firefox', pid: 12345, uid: 1000, sent: 1024, recv: 2048}, 'nethogs firefox');
eq(parseNethogsLine('/usr/bin/python3 /home/u/sync/uploader.py --fast/42/1000\t0\t1.23457e+06').name,
    'uploader.py (python3)', 'nethogs interpreter script');
eq(parseNethogsLine('/usr/bin/python3 /home/u/sync/uploader.py --fast/42/1000\t0\t1.23457e+06').recv,
    1234570, 'nethogs scientific notation');
eq(parseNethogsLine('unknown TCP/0/0\t5\t6'), {name: 'unknown TCP', pid: 0, uid: 0, sent: 5, recv: 6}, 'nethogs unknown');
eq(parseNethogsLine('Refreshing:'), null, 'nethogs refreshing');
eq(parseNethogsLine(''), null, 'nethogs blank');
eq(parseNethogsLine('Unknown connection: 10.0.0.1:443-10.0.0.2:5555'), null, 'nethogs unknown conn');
eq(appName('/opt/google/chrome/chrome --type=renderer'), 'chrome', 'appName chrome');
eq(appName('telegram-desktop'), 'telegram-desktop', 'appName plain');
eq(appName('node /srv/app/server.js'), 'server.js (node)', 'appName node');
eq(isVpnClient('throne'), true, 'vpn throne');
eq(isVpnClient('Throne-core'), true, 'vpn throne core');
eq(isVpnClient('firefox'), false, 'vpn firefox');
eq(classifyNethogsError('pcap_activate(): wlo1: You don\'t have permission to perform this capture'), 'noperm', 'err perm');
eq(classifyNethogsError('Operation not permitted'), 'noperm', 'err eperm');
eq(classifyNethogsError('something else'), 'error', 'err other');

const acc = new AppAccounting();
let d = acc.ingest([{name: 'firefox', pid: 1, sent: 100, recv: 1000}, {name: 'firefox', pid: 2, sent: 10, recv: 50}]);
eq(d.get('firefox'), {drx: 1050, dtx: 110}, 'acc first snapshot counts all, grouped by name');
d = acc.ingest([{name: 'firefox', pid: 1, sent: 150, recv: 1500}, {name: 'firefox', pid: 2, sent: 10, recv: 50}]);
eq(d.get('firefox'), {drx: 500, dtx: 50}, 'acc delta');
d = acc.ingest([{name: 'firefox', pid: 1, sent: 20, recv: 30}]);
eq(d.get('firefox'), {drx: 30, dtx: 20}, 'acc counter reset (pid reused) counts current');
acc.reset();
d = acc.ingest([{name: 'firefox', pid: 1, sent: 5, recv: 7}]);
eq(d.get('firefox'), {drx: 7, dtx: 5}, 'acc after restart');

print(`${passed} passed, ${failed} failed`);
if (failed) System.exit(1);

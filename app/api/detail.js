// Session detail page: coach feedback (our DB) + the session's data (Intervals.icu, fetched live).
// Charts are downsampled here so the phone gets ~20 KB, not the second-by-second streams.
const s = $('Get Session').first().json;
if (!s.id) return [{ json: { error: 'session not found' } }];
const kinds = $('Detail Urls').all().map(i => i.json.kind);
const got = {};
$('Get Intervals').all().forEach((it, i) => { try { got[kinds[i]] = JSON.parse(it.json.data); } catch (e) {} });
let raw = {};
try { raw = JSON.parse(s.raw_json || '{}'); } catch (e) {}
const act = got.act && got.act.id ? got.act : raw;

const type = String(s.sport || act.type || '');
const fam = /swim/i.test(type) ? 'swim' : /run/i.test(type) ? 'run' : /ride/i.test(type) ? 'ride' : 'other';
const sport = { swim: 'Swim', run: 'Run', ride: 'Ride' }[fam] || 'Workout';
const num = v => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
const r0 = v => (v == null ? null : Math.round(v));
const clock = x => { if (x == null || !isFinite(x)) return null; x = Math.round(x); const h = Math.floor(x / 3600), m = Math.floor(x % 3600 / 60), sec = String(x % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`; };
// Speed (m/s) → the sport's own unit: /km for runs, /100m for swims, km/h for rides
const PACE = { run: 1000, swim: 100 };
const paceOf = v => (v > 0 ? (PACE[fam] ? PACE[fam] / v : v * 3.6) : null);
const fmtPace = p => (p == null ? null : PACE[fam] ? clock(p) + (fam === 'swim' ? ' /100m' : ' /km') : p.toFixed(1) + ' km/h');
const cadMul = fam === 'run' ? 2 : 1;  // Intervals stores run cadence per leg: ×2 = steps per minute

// ── Streams ────────────────────────────────────────────────────────────────
const st = {};
(Array.isArray(got.streams) ? got.streams : []).forEach(x => { st[x.type] = x; });
const arr = k => (st[k] && Array.isArray(st[k].data) && !st[k].allNull ? st[k].data : null);
const T = arr('time') || [], D = arr('distance'), V = arr('velocity_smooth'), HR = arr('heartrate'), W = arr('watts'),
  CAD = arr('cadence'), ALT = arr('altitude'), SL = arr('step_length'), LAT = arr('latlng'), LNG = st.latlng && st.latlng.data2;
const n = T.length;
const MOVE = fam === 'swim' ? 0.2 : fam === 'run' ? 0.8 : 1.5;  // m/s: below this the athlete is stopped
const moving = i => !V || V[i] > MOVE;

// Bucket means → ~240 points per chart, all charts share the same buckets (one crosshair moves them all)
const N = Math.min(240, n);
const edges = Array.from({ length: N + 1 }, (_, k) => Math.round(k * n / N));
const mean = (a, f = x => x, onlyMoving = true) => a ? edges.slice(0, -1).map((e, k) => {
  let t = 0, c = 0;
  for (let i = e; i < edges[k + 1]; i++) if (a[i] != null && (!onlyMoving || moving(i))) { t += a[i]; c++; }
  return c ? f(t / c) : null;
}) : null;
const round = (a, dp = 0) => a && a.map(v => (v == null ? null : Number(v.toFixed(dp))));
const series = {};
if (n > 10) {
  series.x = D && D[n - 1] > 200 ? round(edges.slice(0, -1).map(e => D[e] / 1000), 3) : round(edges.slice(0, -1).map(e => T[e] / 60), 2);
  series.x_unit = D && D[n - 1] > 200 ? 'km' : 'min';
  if (V && fam !== 'other') {
    const sp = mean(V);
    series.pace = round(sp.map(v => { const p = paceOf(v); return p == null ? null : PACE[fam] && p > (fam === 'swim' ? 300 : 720) ? null : p; }), 1);
  }
  if (HR) series.hr = round(mean(HR, x => x, false));
  if (W && W.some(v => v > 0)) series.power = round(mean(W));
  if (CAD && CAD.some(v => v > 0)) series.cadence = round(mean(CAD.map(v => (v > 0 ? v * cadMul : null))));
  if (SL && fam === 'run' && SL.some(v => v > 0)) series.stride = round(mean(SL.map(v => (v > 0 ? v / 1000 : null))), 2);
  if (ALT && fam !== 'swim' && !act.trainer) series.alt = round(mean(ALT, x => x, false), 1);
  if (LAT && LNG) {
    const la = mean(LAT, x => x, false), lo = mean(LNG, x => x, false);
    const ok = la.map((v, k) => v != null && lo[k] != null && Math.abs(v) > 0.1);
    if (ok.filter(Boolean).length > 20) {
      const c = Math.cos(la.find((v, k) => ok[k]) * Math.PI / 180);
      const xs = lo.map((v, k) => (ok[k] ? v * c : null)), ys = la.map((v, k) => (ok[k] ? -v : null));
      const f = xs.filter(v => v != null), g = ys.filter(v => v != null);
      const x0 = Math.min(...f), y0 = Math.min(...g), span = Math.max(Math.max(...f) - x0, Math.max(...g) - y0) || 1;
      series.route = xs.map((v, k) => (v == null ? null : [Number(((v - x0) / span).toFixed(4)), Number(((ys[k] - y0) / span).toFixed(4))]));
      series.route_h = Number(((Math.max(...g) - y0) / span).toFixed(4));
      series.route_w = Number(((Math.max(...f) - x0) / span).toFixed(4));
    }
  }
}

// Nearest recorded altitude from index i, walking in direction dir (the stream starts and ends with gaps)
const altAt = (i, dir) => { for (; i >= 0 && i < n; i += dir) if (ALT[i] != null) return ALT[i]; return null; };
// Elevation gain from the watch's (barometric) altitude: Intervals' corrected total over-counts on flat routes
const gain = ALT ? ALT.reduce((g, v, i) => { const p = i ? altAt(i - 1, -1) : null; return v != null && p != null && v > p ? g + v - p : g; }, 0) : null;

// ── Splits (per km run, per 100 m swim, per 5 km ride) ──
// Run/ride time = the watch's recording time (auto-pause gaps removed): matches Strava's splits to ±1 s
const splits = [];
const U = { run: 1000, swim: 100, ride: 5000 }[fam];
if (U && D && n > 10 && D[n - 1] >= U) {
  let from = 0, k = 1;
  const add = (to, dist) => {
    let mv = 0, hr = 0, hc = 0, cd = 0, cc = 0, w = 0, wc = 0;
    for (let i = from + 1; i <= to; i++) {
      const dt = T[i] - T[i - 1];
      if (fam === 'swim' ? moving(i) && dt < 30 : dt <= 10) mv += dt;
      if (HR && HR[i]) { hr += HR[i]; hc++; }
      if (CAD && CAD[i] > 0 && moving(i)) { cd += CAD[i] * cadMul; cc++; }
      if (W && W[i] != null && moving(i)) { w += W[i]; wc++; }
    }
    const pace = mv && dist ? (PACE[fam] ? mv * PACE[fam] / dist : dist / mv * 3.6) : null;
    splits.push({ n: dist < U * 0.98 ? (dist / (fam === 'swim' ? 1 : 1000)).toFixed(fam === 'swim' ? 0 : 2) : String(fam === 'swim' ? k * 100 : fam === 'ride' ? k * 5 : k),
      time: clock(mv), pace: fmtPace(pace), pace_s: pace && Math.round(pace * 10) / 10, hr: hc ? Math.round(hr / hc) : null, cad: cc ? Math.round(cd / cc) : null, power: wc ? Math.round(w / wc) : null,
      elev: ALT && fam !== 'swim' && !act.trainer ? altAt(to, -1) != null && altAt(from, 1) != null ? Math.round(altAt(to, -1) - altAt(from, 1)) : null : null });
  };
  for (let i = 1; i < n; i++) if (D[i] >= k * U) { add(i, D[i] - D[from]); from = i; k++; }
  if (D[n - 1] - D[from] >= U * 0.2) add(n - 1, D[n - 1] - D[from]);
}

// ── Laps (watch laps / workout steps from Intervals) ───────────────────────
const laps = (act.icu_intervals || []).filter(l => l.moving_time > 0).map((l, i) => ({
  n: i + 1, kind: l.type === 'RECOVERY' ? 'rest' : 'work',
  dist: l.distance ? (fam === 'swim' ? Math.round(l.distance) + ' m' : (l.distance / 1000).toFixed(2) + ' km') : null,
  time: clock(l.moving_time), pace: fmtPace(paceOf(l.average_speed)), hr: r0(l.average_heartrate),
  power: r0(l.average_watts), cad: l.average_cadence ? Math.round(l.average_cadence * cadMul) : null,
}));

// Watch auto-laps (every km / 5 km) repeat the splits: hide them
const autoLaps = U && laps.filter(l => l.kind === 'work').slice(0, -1).every(l => Math.abs(parseFloat(l.dist) * (fam === 'swim' ? 1 : 1000) - U) <= U * 0.02);

// ── Best efforts: this session's curve, badge when it is the 12-month best ─
const best = [];
const curve = got.curve, season = got.season && Array.isArray(got.season.list) ? got.season.list[0] : null;
const at = (c, key, target) => { if (!c || !c[key]) return -1; const i = c[key].findIndex(v => Math.abs(v - target) <= target * 0.003); return i; };
const EFFORTS = { run: [[400, '400 m'], [1000, '1K'], [1609.34, '1 mile'], [5000, '5K'], [10000, '10K'], [21097.5, 'Half marathon']],
  swim: [[100, '100 m'], [200, '200 m'], [400, '400 m'], [800, '800 m'], [1000, '1000 m'], [1500, '1500 m'], [1900, '1900 m']],
  ride: [[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min'], [3600, '1 hour']] };
for (const [target, name] of EFFORTS[fam] || []) {
  const key = fam === 'ride' ? 'secs' : 'distance';
  const i = at(curve, key, target);
  if (i < 0 || curve.values[i] == null) continue;
  const v = curve.values[i], j = at(season, key, target);
  const sv = j >= 0 ? season.values[j] : null, top = j >= 0 && season.activity_id && season.activity_id[j] === act.id;
  best.push(fam === 'ride'
    ? { name, value: v + ' W', sub: (act.icu_weight || s.weight_kg) ? (v / (act.icu_weight || s.weight_kg)).toFixed(2) + ' W/kg' : null, top, season: sv ? sv + ' W' : null }
    : { name, value: clock(v), sub: fmtPace(PACE[fam] * v / target), top, season: sv ? clock(sv) : null, secs: v, dist: target });
}

// ── Performance prediction ─────────────────────────────────────────────────
const pred = [];
const effort = d => best.find(b => b.dist === d);
if (fam === 'run') {
  let hist = [];
  try { hist = JSON.parse($('Verify').first().json.history || '[]'); } catch (e) {}
  const snap = hist.filter(h => h.p5k && Math.abs(DateTime.fromISO(h.date).diff(DateTime.fromISO(s.date), 'days').days) <= 14)
    .sort((a, b) => Math.abs(DateTime.fromISO(a.date).diff(DateTime.fromISO(s.date)).as('days')) - Math.abs(DateTime.fromISO(b.date).diff(DateTime.fromISO(s.date)).as('days')))[0];
  if (snap) pred.push({ name: 'COROS watch · ' + DateTime.fromISO(snap.date).toFormat('d LLL'), rows: [['5K', clock(snap.p5k)], ['10K', clock(snap.p10k)], ['Half marathon', clock(snap.phm)]].filter(r => r[1]) });
  // Only from a stretch run near race effort: within 12 % of the watch's 5K pace (an easy run predicts nothing)
  const latest = hist.filter(h => h.p5k).slice(-1)[0];
  const base = latest && [effort(10000), effort(5000)].find(b => b && b.secs / b.dist <= latest.p5k / 5000 * 1.12);
  if (base) {
    const riegel = d => clock(base.secs * Math.pow(d / base.dist, 1.06));
    pred.push({ name: `From this run's best ${base.name} (Riegel)`, rows: [['5K', riegel(5000)], ['10K', riegel(10000)], ['Half marathon', riegel(21097.5)]],
      note: 'Riegel formula: race times from a hard stretch of this run.' });
  }
}
if (fam === 'swim') {
  const b4 = effort(400), b2 = effort(200);
  if (b4 && b2 && b4.secs > b2.secs) {
    const css = (b4.secs - b2.secs) / 2;
    pred.push({ name: "From this swim's best 400 m and 200 m", rows: [['CSS', clock(css) + ' /100m'], ['1.9 km race (CSS + 5 s)', clock(19 * (css + 5))]],
      note: 'A true estimate only after a CSS Test (400 m and 200 m all-out).' });
  }
}
if (fam === 'ride') {
  const ftp = num(act.icu_ftp) || num(s.ftp_at_time);
  const rows = [];
  if (act.icu_pm_ftp) rows.push(['eFTP from this ride', act.icu_pm_ftp + ' W']);
  if (ftp) rows.push(['Your FTP', ftp + ' W'], ['70.3 race power (75–80 %)', Math.round(ftp * 0.75) + '–' + Math.round(ftp * 0.8) + ' W']);
  if (curve && curve.vo2max_5m) rows.push(['VO₂max estimate (5 min power)', curve.vo2max_5m.toFixed(1)]);
  if (rows.length) pred.push({ name: 'Power model (Intervals.icu)', rows });
}

// ── Zones ──────────────────────────────────────────────────────────────────
const zones = [];
const zrow = (secsList, names) => { const tot = secsList.reduce((a, b) => a + (b || 0), 0); return tot ? secsList.map((x, i) => ({ z: names[i], time: clock(x || 0), pct: Math.round(100 * (x || 0) / tot) })) : null; };
const hz = act.icu_hr_zone_times, hzb = act.icu_hr_zones;
if (Array.isArray(hz) && hz.some(Boolean)) {
  const rows = zrow(hz, hz.map((_, i) => `Z${i + 1}` + (hzb && hzb[i] ? (i ? ` · ${hzb[i - 1] + 1}–${hzb[i]}` : ` · ≤${hzb[0]}`) : '')));
  if (rows) zones.push({ name: 'Heart rate zones', unit: 'bpm', rows });
}
const pz = (act.icu_zone_times || []).filter(z => /^Z\d$/.test(z.id));
if (pz.some(z => z.secs)) zones.push({ name: 'Power zones', rows: zrow(pz.map(z => z.secs), pz.map(z => z.id)) });
const pcz = act.pace_zone_times;
if (Array.isArray(pcz) && pcz.some(Boolean)) zones.push({ name: 'Pace zones', rows: zrow(pcz, pcz.map((_, i) => `Z${i + 1}`)) });

// ── Headline stats ─────────────────────────────────────────────────────────
const recorded = fam !== 'swim' && n > 10 ? T.reduce((t, v, i) => (i && v - T[i - 1] <= 10 ? t + v - T[i - 1] : t), 0) : null;
const dist = num(act.distance) || num(s.distance_m), mt = recorded || num(act.moving_time) || num(s.moving_sec), et = num(act.elapsed_time) || num(s.elapsed_sec);
const avgSpeed = num(act.average_speed) || (dist && mt ? dist / mt : null);
const stat = (k, v) => (v == null || v === '' ? null : { k, v: String(v) });
const kcal = num(act.calories) || num(s.calories), load = num(act.icu_training_load) || num(s.tss);
const avgHr = r0(num(act.average_heartrate) || num(s.avg_hr)), maxHr = r0(num(act.max_heartrate) || num(s.max_hr));
const cad = num(act.average_cadence) || num(s.avg_cadence);
const elev = gain != null ? gain : num(act.total_elevation_gain) || num(s.elevation_gain_m);
const distTxt = dist ? (fam === 'swim' ? Math.round(dist) + ' m' : (dist / 1000).toFixed(2) + ' km') : null;
const stats = {
  run: [stat('Distance', distTxt), stat('Moving time', clock(mt)), stat('Avg pace', fmtPace(paceOf(avgSpeed))), stat('Elevation', elev && !act.trainer ? Math.round(elev) + ' m' : null),
    stat('Avg heart rate', avgHr && avgHr + ' bpm'), stat('Max heart rate', maxHr && maxHr + ' bpm'), stat('Cadence', cad && Math.round(cad * 2) + ' spm'),
    stat('Stride', num(act.average_stride) && act.average_stride.toFixed(2) + ' m'), stat('Avg power', r0(num(act.icu_average_watts)) && Math.round(act.icu_average_watts) + ' W'),
    stat('Elapsed time', et && et - mt > 60 ? clock(et) : null), stat('Load', load), stat('Calories', kcal)],
  swim: [stat('Distance', distTxt), stat('Moving time', clock(mt)), stat('Avg pace', fmtPace(paceOf(avgSpeed))), stat('Elapsed time', clock(et)),
    stat('Stroke rate', cad && cad.toFixed(1) + ' spm'), stat('Distance per stroke', num(act.average_stride) && act.average_stride.toFixed(2) + ' m'),
    stat('Avg heart rate', avgHr && avgHr + ' bpm'), stat('Pool', num(act.pool_length) && Math.round(act.pool_length) + ' m'), stat('Load', load), stat('Calories', kcal)],
  ride: [stat('Distance', distTxt), stat('Moving time', clock(mt)), stat('Avg speed', fmtPace(paceOf(avgSpeed))), stat('Elevation', elev ? Math.round(elev) + ' m' : null),
    stat('Avg power', r0(num(act.icu_average_watts) || num(s.avg_power)) && Math.round(num(act.icu_average_watts) || num(s.avg_power)) + ' W'),
    stat('Normalized power', r0(num(act.icu_weighted_avg_watts) || num(s.normalized_power)) && Math.round(num(act.icu_weighted_avg_watts) || num(s.normalized_power)) + ' W'),
    stat('Intensity', num(act.icu_intensity) && Math.round(act.icu_intensity) + ' %'), stat('Load', load),
    stat('Avg heart rate', avgHr && avgHr + ' bpm'), stat('Max heart rate', maxHr && maxHr + ' bpm'), stat('Cadence', cad && Math.round(cad) + ' rpm'),
    stat('Energy', num(act.icu_joules) && Math.round(act.icu_joules / 1000) + ' kJ'), stat('Calories', kcal)],
  other: [stat('Time', clock(mt || et)), stat('Avg heart rate', avgHr && avgHr + ' bpm'), stat('Max heart rate', maxHr && maxHr + ' bpm'), stat('Load', load), stat('Calories', kcal)],
}[fam].filter(Boolean);

// ── Summary lines under each chart (as Strava) ──────────────────────────────
// Max over a 3-second rolling mean: one bad sample should not be the max
const maxRoll = a => { if (!a) return null; let best = null; for (let i = 2; i < a.length; i++) { const w = [a[i - 2], a[i - 1], a[i]]; if (w.every(v => v != null)) { const m = (w[0] + w[1] + w[2]) / 3; if (best == null || m > best) best = m; } } return best; };
const full = splits.filter(r => !r.n.includes('.') && r.pace_s);
const fastest = full.length ? (fam === 'ride' ? Math.max(...full.map(r => r.pace_s)) : Math.min(...full.map(r => r.pace_s))) : null;
const kj = W ? W.reduce((t, v, i) => (i && v != null && T[i] - T[i - 1] <= 10 ? t + v * (T[i] - T[i - 1]) : t), 0) / 1000 : null;
const wAvg = W ? W.filter(v => v != null).reduce((a, b) => a + b, 0) / Math.max(1, W.filter(v => v != null).length) : null;
const rows = (...r) => r.filter(x => x[1] != null && x[1] !== '' && x[1] !== false);
const cadUnit = fam === 'ride' ? ' rpm' : ' spm';
const chartStats = {
  pace: fam === 'ride'
    ? rows(['Avg speed', fmtPace(paceOf(avgSpeed))], ['Max speed', num(act.max_speed) && fmtPace(act.max_speed * 3.6)], ['Moving time', clock(mt)], ['Elapsed time', clock(et)])
    : rows(['Avg pace', fmtPace(paceOf(avgSpeed))], ['Moving time', clock(mt)], ['Avg elapsed pace', dist && et ? fmtPace(paceOf(dist / et)) : null], ['Elapsed time', clock(et)], ['Fastest split', fmtPace(fastest)]),
  hr: rows(['Avg heart rate', avgHr && avgHr + ' bpm'], ['Max heart rate', maxHr && maxHr + ' bpm']),
  power: rows(['Avg power', wAvg && Math.round(num(act.icu_average_watts) || wAvg) + ' W'], ['Total work', kj && Math.round(kj).toLocaleString('en-US') + ' kJ'], ['Max power', maxRoll(W) && Math.round(maxRoll(W)) + ' W']),
  cadence: rows([fam === 'swim' ? 'Avg stroke rate' : 'Avg cadence', cad && Math.round(cad * cadMul) + cadUnit],
    [fam === 'swim' ? 'Max stroke rate' : 'Max cadence', maxRoll(CAD) && Math.round(maxRoll(CAD) * cadMul) + cadUnit]),
  stride: rows(['Avg stride', num(act.average_stride) && act.average_stride.toFixed(2) + ' m']),
  alt: rows(['Elevation gain', gain != null ? Math.round(gain) + ' m' : null], ['Max elevation', ALT && Math.round(Math.max(...ALT.filter(v => v != null))) + ' m']),
};

return [{ json: {
  id: s.id, date: s.date, start: act.start_date_local || s.start_local, name: act.name || s.name, sport, type,
  device: act.device_name || s.device_name, indoor: !!act.trainer || /virtual|indoor|treadmill/i.test(type + ' ' + (act.name || '')),
  grade: s.grade, analysis: s.analysis, feedback: s.user_feedback,
  live: !!(got.act && got.act.id), stats, series, chart_stats: chartStats, splits, laps: laps.length > 1 && laps.length <= 60 && !autoLaps ? laps : [], best, pred, zones,
} }];

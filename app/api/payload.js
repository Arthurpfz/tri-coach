// Only what the app shows: never the raw athlete row (phone, Intervals.icu credentials).
const athlete = $('Get Athlete').first().json;
const plans = $('Get Plans').all().map(i => i.json).filter(p => Array.isArray(p.sessions));
const allLogged = $('Get Sessions').first().json.sessions || [];
const monday = $today.startOf('week').toFormat('yyyy-MM-dd');
const plan = plans.find(p => p['Week Start Date'] === monday) || null;
const logged = allLogged.filter(x => (x.date || '') >= monday);

const sport = s => {
  s = String(s || '').toLowerCase();
  if (s.includes('swim')) return 'Swim';
  if (s.includes('run')) return 'Run';
  if (s.includes('ride') || s.includes('bike') || s.includes('cycl')) return 'Ride';
  if (/workout|weight|strength/.test(s)) return 'Workout';
  return s ? s[0].toUpperCase() + s.slice(1) : 'Other';
};
const mins = v => Math.max(0, Math.round(Number(v) || 0));
const done = logged.map(x => ({ id: x.id, date: x.date, sport: sport(x.sport), duration_min: mins(x.duration_min), grade: x.grade || null, plan_session_id: x.plan_session_id }));

// Same matching as the planner's adherence check: plan id first, then same sport
const matchPlan = (planned, doneList, used = new Set()) => planned.map(p => {
  let m = doneList.find(s => !used.has(s) && s.plan_session_id === p.id);
  if (!m) m = doneList.find(s => !used.has(s) && !s.plan_session_id && s.sport === sport(p.sport));
  if (m) used.add(m);
  return { p, m };
});
const used = new Set();
const sessions = matchPlan(plan ? plan.sessions : [], done, used).map(({ p, m }) =>
  ({ id: p.id, label: p.label, sport: sport(p.sport), duration_min: mins(p.duration_min), pinned_day: p.pinned_day || null,
    description: p.description, done: m ? { id: m.id, date: m.date, duration_min: m.duration_min, grade: m.grade } : null }));
const extras = done.filter(s => !used.has(s)).map(({ plan_session_id, ...s }) => s);
const sum = a => a.reduce((t, x) => t + (Number(x.duration_min) || 0), 0);

// Months (current first, then the 5 before): calendar weeks Monday → Sunday covering each month
const MONTHS = 6;
const iso = d => d.toFormat('yyyy-MM-dd');
const all = allLogged.map(x => ({ id: x.id, date: x.date, sport: sport(x.sport), duration_min: mins(x.duration_min), plan_session_id: x.plan_session_id }));
const buildMonth = mStart => {
  const mEnd = mStart.endOf('month');
  const inMonth = all.filter(s => s.date >= iso(mStart) && s.date <= iso(mEnd));
  const weeks = [];
  for (let w = mStart.startOf('week'); w <= mEnd; w = w.plus({ weeks: 1 })) {
    const p = plans.find(x => x['Week Start Date'] === iso(w));
    weeks.push({ start: iso(w), planned_min: p ? sum(p.sessions.map(s => ({ duration_min: mins(s.duration_min) }))) : null,
      done_min: sum(all.filter(s => s.date >= iso(w) && s.date < iso(w.plus({ weeks: 1 })))) });
  }
  const days = [];
  for (let d = mStart.startOf('week'); d <= mEnd.endOf('week'); d = d.plus({ days: 1 })) {
    days.push({ date: iso(d), in_month: d.month === mStart.month, sessions: all.filter(s => s.date === iso(d)).map(s => ({ id: s.id, sport: s.sport, duration_min: s.duration_min })) });
  }
  const bySport = {};
  for (const s of inMonth) { const b = bySport[s.sport] || (bySport[s.sport] = { sport: s.sport, n: 0, min: 0 }); b.n++; b.min += s.duration_min; }
  return { name: mStart.toFormat('LLLL yyyy'), start: iso(mStart), done_min: sum(inMonth), sessions: inMonth.length,
    longest_run: Math.max(0, ...inMonth.filter(s => s.sport === 'Run').map(s => s.duration_min)),
    weeks, days, by_sport: Object.values(bySport).sort((a, b) => b.min - a.min) };
};
const months = Array.from({ length: MONTHS }, (_, k) => buildMonth($today.startOf('month').minus({ months: k })));

// Principles page → sections of blocks (p, h3, ul, table)
const raw = String($('Verify').first().json.page || '');
const updated = (raw.match(/^updated:\s*'?([\d-]+)/m) || [])[1] || null;
const clean = s => s.replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1').replace(/\[\[([^\]]+)\]\]/g, '$1');
const sections = raw.replace(/^---[\s\S]*?\n---\n/, '').split(/^## /m).slice(1)
  .filter(s => /^\d+\./.test(s))
  .map(s => {
    const lines = s.split('\n');
    const head = lines.shift();
    const blocks = [];
    for (const l of lines.map(clean)) {
      const last = blocks[blocks.length - 1];
      if (/^\|[-\s|]+\|$/.test(l)) continue;
      if (l.startsWith('|')) {
        const cells = l.split('|').slice(1, -1).map(c => c.trim());
        if (last && last.type === 'table') last.rows.push(cells); else blocks.push({ type: 'table', head: cells, rows: [] });
      } else if (l.startsWith('- ')) {
        if (last && last.type === 'ul') last.items.push(l.slice(2)); else blocks.push({ type: 'ul', items: [l.slice(2)] });
      } else if (l.startsWith('### ')) blocks.push({ type: 'h3', text: l.slice(4) });
      else if (l.trim()) blocks.push({ type: 'p', text: l.trim() });
    }
    return { n: Number(head.split('.')[0]), title: head.replace(/^\d+\.\s*/, '').trim(), blocks };
  });

const fp = String(athlete['Fitness Profile'] || '');
const grab = re => (fp.match(re) || [])[1] || null;

// COROS fitness history (weekly): latest snapshot, ~4 weeks earlier, gap to the 5K checkpoint
let coros = null;
try {
  const p = predictions(JSON.parse($('Verify').first().json.history || '[]'));
  if (p) coros = { ...p.now, ago: p.ago, gap: p.gap, gap_ago: p.gapAgo };
} catch (e) {}

// ── "On track?" per month ──────────────────────────────────────────────────────
// Weekly habits from the principles (sections 3-4). A started week counts; the current week only once met.
const HABITS = [
  ['Volume', '75 % of plan', (w, p) => sum(w) >= 0.75 * (p ? sum(p.sessions.map(s => ({ duration_min: mins(s.duration_min) }))) : 400)],
  ['Swims', '2 a week', w => w.filter(s => s.sport === 'Swim').length >= 2],
  ['Long run', '60 min+', w => w.some(s => s.sport === 'Run' && s.duration_min >= 60)],
  ['Strength', '1 a week', w => w.some(s => s.sport === 'Workout')],
  ['Key sessions', '2 of 3 done', (w, p) => { const k = p ? matchPlan(p.sessions.filter(x => /^KEY/.test(x.label || '')), w) : []; return k.length ? k.filter(x => x.m).length >= k.length * 2 / 3 : null; }],
];
const thisMonday = $today.startOf('week');
const habitsOf = m => {
  const started = m.weeks.filter(w => DateTime.fromISO(w.start) <= thisMonday);
  return HABITS.map(([name, target, test]) => ({ name, target, weeks: started.map(w => {
    const ws = DateTime.fromISO(w.start);
    const v = test(all.filter(s => s.date >= iso(ws) && s.date < iso(ws.plus({ weeks: 1 }))), plans.find(x => x['Week Start Date'] === w.start));
    return { start: w.start, v: v === null ? null : (v ? true : (ws < thisMonday ? false : null)) };
  }) }));
};

// Next checkpoint (section 2 table) and the trajectory toward it, for the current month
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const secs = t => String(t).split(':').map(Number).reduce((a, v) => a * 60 + v, 0);
const clock = s => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const cpTable = ((sections.find(s => s.n === 2) || {}).blocks || []).find(b => b.type === 'table');
let year = $today.year;
const cps = (cpTable ? cpTable.rows : []).map(r => {
  const m = r[0].replace(/\*/g, '').toLowerCase().match(/(\d{1,2})?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{4})?/);
  if (!m) return null;
  year = m[3] ? Number(m[3]) : year;
  const d = m[1] ? DateTime.local(year, MON.indexOf(m[2]) + 1, Number(m[1])) : DateTime.local(year, MON.indexOf(m[2]) + 1, 1).endOf('month').startOf('day');
  return { label: r[0].replace(/\*/g, ''), date: d, cell: re => { const i = cpTable.head.findIndex(h => re.test(h)); return i > 0 ? (r[i] || '').replace(/\*\*/g, '') : ''; } };
}).filter(Boolean);
const next = cps.find(c => c.date >= $today);
const trajectory = [];
if (next) {
  const days = next.date.diff($today, 'days').days;
  let hist = [];
  try { hist = JSON.parse($('Verify').first().json.history || '[]').filter(h => h.p5k).sort((a, b) => (a.date < b.date ? -1 : 1)); } catch (e) {}
  const g5 = (next.cell(/run/i).match(/5K\s*([\d:]+)/i) || [])[1];
  if (g5 && hist.length) {
    const now = hist[hist.length - 1], target = secs(g5) * 5;
    const old = hist.slice().reverse().find(h => DateTime.fromISO(now.date).diff(DateTime.fromISO(h.date), 'days').days >= 21);
    const span = old ? DateTime.fromISO(now.date).diff(DateTime.fromISO(old.date), 'days').days : 0;
    const rate = old ? (old.p5k - now.p5k) / span : null;  // s faster per day
    const projected = rate === null ? null : now.p5k - Math.max(0, rate) * days;
    trajectory.push({ name: '5K (watch prediction)', now: clock(now.p5k), target: clock(target), projected: projected === null ? null : clock(projected),
      ok: projected === null ? null : projected <= target,
      note: rate === null ? 'trend once 3 weeks of watch data exist' : (rate > 0 ? clock(rate * 30) + ' faster per month' : 'not improving') });
  }
  const gl = Number((next.cell(/run/i).match(/long run\s*(\d+)/i) || [])[1]);
  if (gl) {
    const cur = months[0].longest_run, prev = months[1] ? months[1].longest_run : cur;
    const projected = Math.round(cur + Math.max(0, cur - prev) * days / 30);
    trajectory.push({ name: 'Long run', now: cur + ' min', target: gl + ' min', projected: projected + ' min', ok: projected >= gl,
      note: cur > prev ? '+' + (cur - prev) + ' min vs last month' : 'not longer than last month' });
  }
  const gc = (next.cell(/swim/i).match(/\d:\d\d/) || [])[0], css = grab(/CSS:\s*([\d:]+)/);
  if (gc && css) trajectory.push({ name: 'Swim CSS', now: css, target: gc, projected: null, ok: null,
    note: secs(css) <= secs(gc) ? 'reached' : (secs(css) - secs(gc)) + ' s to find: next CSS Test tells' });
}

months.forEach((m, i) => {
  const habits = habitsOf(m);
  const cells = habits.flatMap(h => h.weeks.map(w => w.v)).filter(v => v !== null);
  const met = cells.filter(Boolean).length, total = cells.length;
  const habitsOk = total ? met / total >= 0.6 : null;
  const traj = i === 0 ? trajectory : [];
  const short = traj.filter(t => t.ok === false);
  const weakest = habits.map(h => { const v = h.weeks.map(w => w.v).filter(x => x !== null); return { h, met: v.filter(Boolean).length, n: v.length }; })
    .filter(x => x.n).sort((a, b) => a.met / a.n - b.met / b.n)[0];
  const fails = (habitsOk === false ? 1 : 0) + (short.length ? 1 : 0) + (i > 0 && total && met / total < 0.4 ? 1 : 0);
  m.track = {
    verdict: habitsOk === null && !traj.some(t => t.ok !== null) ? 'Too early' : ['On track', 'At risk', 'Off track'][Math.min(2, fails)],
    reason: short.length ? `${short[0].name} heads to ${short[0].projected} vs ${short[0].target} by ${next.label}`
      : habitsOk === false && weakest ? `${weakest.h.name}: ${weakest.met} of ${weakest.n} weeks (${weakest.h.target})`
      : 'Habits and trend on course',
    score: { met, total }, habits, trajectory: traj, checkpoint: i === 0 && next ? next.label : null,
  };
});

return [{ json: {
  week: {
    start: plan ? plan['Week Start Date'] : $today.startOf('week').toFormat('yyyy-MM-dd'),
    focus: plan ? plan.Focus : null,
    sessions, extras,
    planned_min: sum(sessions), done_min: sum(done),
  },
  athlete: {
    race_name: athlete['Race Name'], race_date: athlete['Race Date'],
    tests: { css: grab(/CSS:\s*([\d:]+)/), run_threshold: grab(/Run Threshold:\s*([\d:]+)/), ftp: grab(/FTP:\s*(\d+)/) },
  },
  months,
  page: { updated, sections },
  coros,
} }];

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
const done = logged.map(x => ({ date: x.date, sport: sport(x.sport), duration_min: mins(x.duration_min), grade: x.grade || null, plan_session_id: x.plan_session_id }));

// Same matching as the planner's adherence check: plan id first, then same sport
const used = new Set();
const sessions = (plan ? plan.sessions : []).map(p => {
  let m = done.find(s => !used.has(s) && s.plan_session_id === p.id);
  if (!m) m = done.find(s => !used.has(s) && !s.plan_session_id && s.sport === sport(p.sport));
  if (m) used.add(m);
  return { id: p.id, label: p.label, sport: sport(p.sport), duration_min: mins(p.duration_min), pinned_day: p.pinned_day || null,
    description: p.description, done: m ? { date: m.date, duration_min: m.duration_min, grade: m.grade } : null };
});
const extras = done.filter(s => !used.has(s)).map(({ plan_session_id, ...s }) => s);
const sum = a => a.reduce((t, x) => t + (Number(x.duration_min) || 0), 0);

// Months (current first, then the 5 before): calendar weeks Monday → Sunday covering each month
const MONTHS = 6;
const iso = d => d.toFormat('yyyy-MM-dd');
const all = allLogged.map(x => ({ date: x.date, sport: sport(x.sport), duration_min: mins(x.duration_min), grade: x.grade || null }));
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
    days.push({ date: iso(d), in_month: d.month === mStart.month, sessions: all.filter(s => s.date === iso(d)).map(({ date, ...s }) => s) });
  }
  const bySport = {}, grades = {};
  for (const s of inMonth) {
    const b = bySport[s.sport] || (bySport[s.sport] = { sport: s.sport, n: 0, min: 0 }); b.n++; b.min += s.duration_min;
    if (s.grade) grades[s.grade] = (grades[s.grade] || 0) + 1;
  }
  return { name: mStart.toFormat('LLLL yyyy'), start: iso(mStart), done_min: sum(inMonth), sessions: inMonth.length,
    weeks, days, by_sport: Object.values(bySport).sort((a, b) => b.min - a.min), grades };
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

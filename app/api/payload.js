// Only what the app shows: never the raw athlete row (phone, Intervals.icu credentials).
const athlete = $('Get Athlete').first().json;
const plan = $('Get Week Plan').all().map(i => i.json).find(p => Array.isArray(p.sessions)) || null;
const logged = ($('Get Week Sessions').first().json.sessions || []);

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
  page: { updated, sections },
  coros,
} }];

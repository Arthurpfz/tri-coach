// COROS fitness history (written weekly by coros/watch_sync.py) → progress vs the 5K checkpoint. Shared by the Monthly Review and the app.
const predictions = hist => {
  hist = (Array.isArray(hist) ? hist : []).filter(h => h && h.date).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!hist.length) return null;
  const now = hist[hist.length - 1];
  const cut = new Date(new Date(now.date).getTime() - 26 * 864e5).toISOString().slice(0, 10);
  const ago = hist.filter(h => h.date <= cut).pop() || null;  // ~4 weeks earlier
  const t = s => s == null ? '?' : (s >= 3600 ? Math.floor(s / 3600) + ':' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') : Math.floor(s / 60)) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  const goal5k = now.goal_5k ? now.goal_5k * 5 : null;  // checkpoint 5K time, s
  const gap = h => h && h.p5k && goal5k ? h.p5k - goal5k : null;
  const d = (a, b) => a === b ? 'same as' : Math.abs(a - b) + ' s ' + (a < b ? 'faster than' : 'slower than');
  const lines = [
    `5K prediction ${t(now.p5k)} (${t(now.p5k / 5)}/km) vs checkpoint ${t(goal5k)} (${t(now.goal_5k)}/km) by ${now.goal_5k_by}: ` +
      (gap(now) > 0 ? `${t(gap(now))} to find` : 'checkpoint already reached') + (ago ? ` (4 weeks ago: ${gap(ago) > 0 ? t(gap(ago)) + ' to find' : 'reached'})` : ''),
    `Threshold pace ${t(now.threshold)}/km` + (ago && ago.threshold && now.threshold ? ` (${d(now.threshold, ago.threshold)} 4 weeks ago)` : ''),
    `Half marathon prediction ${t(now.phm)} (${t(now.phm / 21.0975)}/km); race-run targets off the bike: Lion 5:10/km, Erkner 5:00/km`,
    `VO2max ${now.vo2max ?? '?'}` + (ago && ago.vo2max != null ? ` (4 weeks ago ${ago.vo2max})` : ''),
  ];
  return { now, ago, gap: gap(now), gapAgo: gap(ago), lines, fmt: t };
};

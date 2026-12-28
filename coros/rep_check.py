#!/usr/bin/env python3
"""Rep check for one activity, run by the Daily Checkin / Backfill (SSH) before the analysis.

Usage: rep_check.py <activity start, UTC ISO>
Finds the COROS activity that started then. If it was recorded from a watch workout with targets
(Threshold, Race Pace, 5K Pace, Long+RP, Brick Run, CSS 200s), compares each rep with its target
and prints one JSON line: {"matched": true, "summary": "...", "reps": [...]} or {"matched": false}.
"""
import json, re, sys, datetime as dt
from watch_sync import call, mmss, STATE, WORKOUTS, library_ids

RUN_CODES, SWIM_CODES, INDOOR = [100, 101, 102, 103], [300], 101
TOLERANCE = 3  # s/km (run) or s/rep (swim) of grace around the target range


def steps(course):
    """Watch workout as a flat list of plain steps (interval groups expanded)."""
    out = []
    for s in course['sections']:
        out += [p for _ in range(s.get('repeats', 1)) for p in s['sets']] if s.get('intervalGroup') else [s]
    return out


def find_activity(start):
    days = [(start + dt.timedelta(days=d)).strftime('%Y%m%d') for d in (-1, 1)]
    recs = call('querySportRecords', {'startDate': days[0], 'endDate': days[1], 'sportTypeCodes': RUN_CODES + SWIM_CODES})
    for m in re.finditer(r'Location: (.+?)\n.*?startTimestamp=(\d+).*?LabelId: (\d+) \| SportType: (\d+)', recs, re.S):
        name, ts, label, sport = m.group(1).strip(), int(m.group(2)), m.group(3), int(m.group(4))
        if abs(ts - start.timestamp()) <= 180:
            return name, label, sport
    return None


def laps_of(label, sport):
    groups = json.loads(call('queryActivityLapData', {'labelId': label, 'sportType': sport}))['lapGroups']
    return next((g['laps'] for g in groups if g['type'] == 2), [])


def status(value, lo, hi):
    return 'on target' if lo - TOLERANCE <= value <= hi + TOLERANCE else ('fast' if value < lo else 'slow')


def check_run(name, label, sport, state):
    lo, hi = state['paces'][name]
    detail = call('queryWorkoutDetails', {'workoutId': library_ids()[name]})
    plan = steps(json.loads(re.search(r'Course JSON: (\{.*\})', detail).group(1)))
    laps = [l for l in laps_of(label, sport) if l['distance'] > 0]
    pairs = list(zip(plan, laps))
    # One lap per step when the workout ran as built; if timed laps don't fit their steps (extra lap press,
    # workout stopped and restarted), fall back to the laps whose length fits a rep
    if any(st.get('targetType') == 2 and abs(lap['time'] - st['targetValue']) > 0.25 * st['targetValue'] for st, lap in pairs):
        rep_steps = [st for st in plan if st.get('intensityType') == 2]
        dur = rep_steps[0].get('targetValue') if rep_steps and rep_steps[0].get('targetType') == 2 else None
        pairs = [(rep_steps[0], l) for l in laps if dur and abs(l['time'] - dur) <= 0.15 * dur][:len(rep_steps)]
    reps = []
    for st, lap in pairs:
        if st.get('intensityType') != 2:
            continue
        pace = round(lap['time'] / (lap['distance'] / 100000))
        reps.append({'n': len(reps) + 1, 'pace': mmss(pace), 'time': mmss(round(lap['time'])), 'status': status(pace, lo, hi)})
    want = sum(1 for st in plan if st.get('intensityType') == 2)
    target = f'{mmss(lo)}-{mmss(hi)}/km'
    if sport == INDOOR:
        summary = f'{name} on the treadmill: {len(reps)}/{want} reps done. Pace not graded (no foot pod: wrist pace is a guess indoors)'
        for r in reps:
            r.pop('status'); r.pop('pace')
    else:
        on = [r for r in reps if r['status'] == 'on target']
        off = ', '.join(f"rep {r['n']} {r['status']} {r['pace']}" for r in reps if r['status'] != 'on target')
        summary = f'{name}: {len(on)}/{want} reps on target ({target})' + (f'; {off}' if off else '') + ('' if len(reps) == want else f'; {want - len(reps)} rep(s) missing')
    return {'matched': True, 'workout': name, 'target': target, 'reps': reps, 'summary': summary + '.'}


def check_swim(label, state):
    css = state['css']
    lo, hi = 2 * css - 5, 2 * css + 5
    # Pool reps sit in lap group 1 among the single lengths; mode 2 = work rep (4 = warm-up, 3 = rest)
    groups = json.loads(call('queryActivityLapData', {'labelId': label, 'sportType': 300}))['lapGroups']
    laps = [l for g in groups for l in g['laps'] if l['distance'] == 20000 and l.get('mode') == 2]
    reps = [{'n': i + 1, 'time': mmss(round(l['time'])), 'status': status(round(l['time']), lo, hi)} for i, l in enumerate(laps)]
    on = [r for r in reps if r['status'] == 'on target']
    off = ', '.join(f"rep {r['n']} {r['status']} {r['time']}" for r in reps if r['status'] != 'on target')
    if not reps:
        return {'matched': True, 'workout': 'CSS 200s', 'reps': [], 'summary': 'CSS 200s: no 200 m reps found in the laps.'}
    summary = f'CSS 200s: {len(on)}/{len(reps)} reps on target ({mmss(lo)}-{mmss(hi)} per 200 m, CSS {mmss(css)})' + (f'; {off}' if off else '')
    return {'matched': True, 'workout': 'CSS 200s', 'target': f'{mmss(lo)}-{mmss(hi)}', 'reps': reps, 'summary': summary + '.'}


def main():
    start = dt.datetime.fromisoformat(sys.argv[1].replace('Z', '+00:00'))
    found = find_activity(start)
    if not found:
        return {'matched': False, 'why': 'no COROS activity at that time'}
    name, label, sport = found
    state = json.load(open(STATE))
    if name == 'CSS 200s' and sport == 300:
        return check_swim(label, state)
    if name in WORKOUTS and name in state.get('paces', {}) and sport in RUN_CODES:
        return check_run(name, label, sport, state)
    return {'matched': False, 'why': f'"{name}" is not a graded watch workout'}


if __name__ == '__main__':
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as e:
        print(json.dumps({'matched': False, 'error': str(e)[:300]}))

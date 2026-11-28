#!/usr/bin/env python3
"""Weekly COROS watch sync, run by the Sunday Planner (SSH) before it writes the plan.

1. Reads live fitness from COROS (threshold pace, predictions).
2. Finds the latest "CSS Test" pool swim and computes CSS = (T400 - T200) / 2.
3. Sets the pace targets of the run workouts in the COROS library:
   Threshold = COROS threshold ±5 s · race-pace workouts = goal pace of the next race ·
   5K Pace = 5K pace of the next checkpoint. Swims can't be edited through the MCP.
Prints one JSON line for the planner. State: /opt/workbench/coros/watch-state.json.
"""
import json, re, subprocess, sys, datetime as dt

COROS = '/opt/workbench/coros.sh'
STATE = '/opt/workbench/coros/watch-state.json'
HISTORY = '/opt/workbench/coros/fitness-history.json'  # COROS fitness snapshots (Monthly Review, app)
DB = 'tricoach-db-tricoach-db-1'
LION, ERKNER = dt.date(2027, 5, 22), dt.date(2027, 9, 12)
FIVE_K = [(dt.date(2027, 1, 31), 282), (dt.date(2027, 3, 31), 278), (LION, 275), (ERKNER, 270)]
WORKOUTS = {'Threshold': 'T', 'Race Pace': 'RP', 'Long+RP': 'RP', 'Brick Run': 'RP', '5K Pace': 'K5'}


def call(tool, args=None):
    out = json.loads(subprocess.check_output([COROS, 'call-tool', '--tool', tool, '--arguments-json', json.dumps(args or {})], timeout=120))
    text = out['content'][0]['text']
    text = json.loads(text) if text.startswith('"') else text
    if out.get('isError'):
        raise RuntimeError(f'{tool}: {text[:300]}')
    return text


def mmss(s):
    return f'{s // 60}:{s % 60:02d}'


def secs(m):
    a, b = m.split(':')
    return int(a) * 60 + int(b)


def targets(today, threshold):
    rp = 310 if today <= LION else 300
    k5 = next((p for d, p in FIVE_K if today <= d), FIVE_K[-1][1])
    return {'T': [threshold - 5, threshold + 5], 'RP': [rp - 5, rp + 5], 'K5': [k5 - 2, k5 + 6]}


def library_ids():
    lib = call('queryWorkoutLibrary', {'sportType': 1})
    return dict(re.findall(r'^\d+\. (.+?) \[Running\].*?\n\s+Workout ID: (\d+)', lib, re.M))


def save_snapshot(today, fitness):
    """One snapshot per day: threshold pace, VO2max and race predictions (seconds)."""
    goal_by, goal = next(((d, p) for d, p in FIVE_K if today <= d), FIVE_K[-1])
    snap = {'date': today.isoformat(), 'goal_5k': goal, 'goal_5k_by': goal_by.isoformat()}
    for key, label in (('threshold', 'Threshold Pace'), ('p5k', '5 km Prediction'), ('p10k', '10 km Prediction'), ('phm', 'Half Marathon Prediction')):
        m = re.search(label + r': ([\d:]+)', fitness)
        if m:
            snap[key] = sum(int(v) * 60 ** i for i, v in enumerate(reversed(m.group(1).split(':'))))
    m = re.search(r'VO2max: (\d+)', fitness)
    if m:
        snap['vo2max'] = int(m.group(1))
    try:
        hist = json.load(open(HISTORY))
    except FileNotFoundError:
        hist = []
    json.dump(([h for h in hist if h['date'] != snap['date']] + [snap])[-104:], open(HISTORY, 'w'))


def latest_css_test(since):
    """Newest pool swim named 'CSS Test' after `since`: CSS from its fastest 400 m and 200 m laps."""
    start = max(since, dt.date.today() - dt.timedelta(days=120)).strftime('%Y%m%d')
    recs = call('querySportRecords', {'startDate': start, 'sportTypeCodes': [300]})
    tests = re.findall(r'— (\d{4}-\d{2}-\d{2})\n\s+Location: CSS Test\b.*?LabelId: (\d+)', recs, re.S | re.I)
    for day, label in sorted(tests, reverse=True):
        if dt.date.fromisoformat(day) <= since:
            continue
        laps = [l for g in json.loads(call('queryActivityLapData', {'labelId': label, 'sportType': 300}))['lapGroups'] for l in g['laps']]
        best = {d: min((l['time'] for l in laps if l['distance'] == d * 100), default=None) for d in (400, 200)}
        if best[400] and best[200]:
            css = round((best[400] - best[200]) / 2)
            if 85 <= css <= 170:  # 1:25-2:50 /100m, else a mis-recorded test
                return {'css': css, 'date': day, 't400': round(best[400]), 't200': round(best[200])}
    return None


def set_css_in_db(css):
    js = ("const H={'X-API-Key':process.env.API_KEY,'Content-Type':'application/json'};"
          "fetch('http://localhost:3000/athletes/1',{headers:H}).then(r=>r.json()).then(a=>{"
          "const f=a['Fitness Profile'].replace(/Swim CSS: [0-9:]+\\/100m/, 'Swim CSS: " + mmss(css) + "/100m');"
          "return fetch('http://localhost:3000/athletes/1',{method:'PUT',headers:H,body:JSON.stringify({fitness_profile:f})})})"
          ".then(r=>{if(!r.ok)process.exit(1)})")
    subprocess.run(['docker', 'exec', '-i', DB, 'node', '-'], input=js.encode(), check=True, timeout=60)


def main():
    today = dt.date.today()
    try:
        state = json.load(open(STATE))
    except FileNotFoundError:
        state = {'css': 125, 'css_date': '2026-11-28', 'paces': {}}
    out = {'ok': True, 'changed': [], 'errors': []}

    fitness = call('queryFitnessAssessmentOverview')
    out['fitness'] = ' · '.join(l.strip() for l in fitness.split('\n') if ':' in l)
    m = re.search(r'Threshold Pace: (\d+:\d\d)', fitness)
    threshold = secs(m.group(1)) if m else state.get('threshold', 310)
    save_snapshot(today, fitness)
    state['threshold'] = threshold

    try:
        test = latest_css_test(dt.date.fromisoformat(state['css_date']))
        if test:
            out['css_test'] = test
            state['css'], state['css_date'] = test['css'], test['date']
            set_css_in_db(test['css'])
    except Exception as e:
        out['errors'].append(f'CSS test: {e}')

    want = targets(today, threshold)
    ids = library_ids()
    for name, key in WORKOUTS.items():
        a, b = want[key]
        if state['paces'].get(name) == [a, b]:
            continue
        try:
            detail = call('queryWorkoutDetails', {'workoutId': ids[name]})
            course = json.loads(re.search(r'Course JSON: (\{.*\})', detail).group(1))
            old = None
            for s in course['sections']:
                for p in (s.get('sets') or [s]):
                    if p.get('intensityType') == 2 and 'intensityValueStart' in p:
                        old = old or [p['intensityValueStart'], p['intensityValueEnd']]
                        p['intensityValueStart'], p['intensityValueEnd'] = a, b
            if old != [a, b]:
                if old:
                    course['courseDescription'] = course['courseDescription'].replace(f'{mmss(old[0])}-{mmss(old[1])}', f'{mmss(a)}-{mmss(b)}')
                call('updateWorkoutDetails', {'workoutId': ids[name], 'course': course})
                out['changed'].append({'name': name, 'from': [mmss(x) for x in old or []], 'to': [mmss(a), mmss(b)]})
            state['paces'][name] = [a, b]
        except Exception as e:
            out['errors'].append(f'{name}: {e}')

    json.dump(state, open(STATE, 'w'))
    out['css'] = mmss(state['css'])
    out['css_date'] = state['css_date']
    out['paces'] = {k: [mmss(x) for x in v] for k, v in want.items()}
    print(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(json.dumps({'ok': False, 'errors': [str(e)[:300]]}))
        sys.exit(1)

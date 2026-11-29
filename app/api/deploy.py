#!/usr/bin/env python3
"""Build the "Coach Tri - App API" n8n workflow from verify.js + payload.js and create/update it.
Run on the VPS: python3 app/api/deploy.py"""
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
API = '/opt/vault/n8n-api.sh'
NAME = 'Coach Tri - App API'
ORIGIN = 'https://croissant-coach.netlify.app'
DB = {"authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth", "options": {}}
DB_CRED = {"httpHeaderAuth": {"id": "6GNzKYNE1JAz77RL", "name": "Tricoach DB"}}
SSH_CRED = {"sshPrivateKey": {"id": "FsZHqVr40gzGCz9I", "name": "VPS SSH (n8n-runner)"}}
js = lambda f: open(os.path.join(HERE, f)).read()

def node(name, typ, ver, x, params, **extra):
    return {"id": name.lower().replace(' ', '-'), "name": name, "type": "n8n-nodes-base." + typ, "typeVersion": ver,
            "position": [x, 0], "parameters": params, **extra}

def get(name, x, url, query=()):
    p = {"method": "GET", "url": "https://coach-db.arthurpfz.com" + url, **DB}
    if query:
        p.update(sendQuery=True, queryParameters={"parameters": [{"name": k, "value": v} for k, v in query]})
    return node(name, 'httpRequest', 4.2, x, p, credentials=DB_CRED, alwaysOutputData=True)

nodes = [
    node('Webhook', 'webhook', 2, 0, {"path": "coach-app", "httpMethod": "POST", "responseMode": "responseNode",
                                      "options": {"allowedOrigins": ORIGIN}}, webhookId="coach-app"),
    node('Read Key And Page', 'ssh', 1, 200, {"command": "cat /opt/workbench/coach-app.key; printf '\\n---8<---\\n'; cat /opt/vault/wiki/triathlon-principles.md; printf '\\n---8<---\\n'; cat /opt/workbench/coros/fitness-history.json 2>/dev/null",
                                              "cwd": "/", "authentication": "privateKey"}, credentials=SSH_CRED),
    node('Verify', 'code', 2, 400, {"mode": "runOnceForAllItems", "jsCode": js('verify.js')}),
    node('Allowed?', 'if', 2, 600, {"conditions": {"options": {"caseSensitive": True, "typeValidation": "strict"}, "combinator": "and",
         "conditions": [{"id": "ok", "leftValue": "={{ $json.ok }}", "rightValue": True, "operator": {"type": "boolean", "operation": "true", "singleValue": True}}]}, "options": {}}),
    node('Detail?', 'if', 2, 800, {"conditions": {"options": {"caseSensitive": True, "typeValidation": "strict"}, "combinator": "and",
         "conditions": [{"id": "d", "leftValue": "={{ /^\\d+$/.test(String($('Webhook').first().json.body.session || '')) }}", "rightValue": True,
                         "operator": {"type": "boolean", "operation": "true", "singleValue": True}}]}, "options": {}}),
    get('Get Athlete', 1000, '/athletes/1'),
    # Sessions from the Monday of the week holding the 1st of the month 5 months ago (Months tab; covers this week too); then every weekly plan
    get('Get Sessions', 1200, '/sessions', [("athlete_id", "1"), ("date_from", "={{ $today.startOf('month').minus({ months: 5 }).startOf('week').toFormat('yyyy-MM-dd') }}"), ("limit", "1000"), ("wrap", "1")]),
    get('Get Plans', 1400, '/weekly-plans', [("athlete_id", "1")]),
    node('Build Payload', 'code', 2, 1600, {"mode": "runOnceForAllItems", "jsCode": open(os.path.join(HERE, '../../coros/predictions.js')).read() + js('payload.js')}),
    node('Respond Data', 'respondToWebhook', 1.1, 1800, {"respondWith": "json", "responseBody": "={{ JSON.stringify($json) }}", "options": {}}),
    node('Respond 403', 'respondToWebhook', 1.1, 800, {"respondWith": "json", "responseBody": "={{ JSON.stringify({ error: $json.why }) }}",
                                                        "options": {"responseCode": 403}}),
]
nodes[-1]['position'][1] = 200
# Session detail (tap a done session): coach feedback from our DB, the data live from Intervals.icu
ICU_CRED = {"httpBasicAuth": {"id": "ms91wbaCvecB3tqQ", "name": "Intervals.icu API"}}
detail = [
    {**get('Get Session', 1000, ''), "onError": "continueRegularOutput"},
    node('Detail Urls', 'code', 2, 1200, {"mode": "runOnceForAllItems", "jsCode": js('detail-urls.js')}),
    node('Get Intervals', 'httpRequest', 4.2, 1400, {"url": "={{ $json.url }}", "authentication": "genericCredentialType", "genericAuthType": "httpBasicAuth",
         "options": {"response": {"response": {"responseFormat": "text"}}}}, credentials=ICU_CRED, onError="continueRegularOutput"),
    node('Build Detail', 'code', 2, 1600, {"mode": "runOnceForAllItems", "jsCode": js('detail.js')}),
    node('Respond Detail', 'respondToWebhook', 1.1, 1800, {"respondWith": "json", "responseBody": "={{ JSON.stringify($json) }}", "options": {}}),
]
detail[0]['parameters']['url'] = "=https://coach-db.arthurpfz.com/sessions/{{ Number($('Webhook').first().json.body.session) }}"
for d in detail:
    d['position'][1] = -200
nodes += detail
chain = ['Webhook', 'Read Key And Page', 'Verify', 'Allowed?', 'Detail?', 'Get Athlete', 'Get Sessions', 'Get Plans', 'Build Payload', 'Respond Data']
conn = {a: {"main": [[{"node": b, "type": "main", "index": 0}]]} for a, b in zip(chain, chain[1:])}
conn['Allowed?']['main'].append([{"node": "Respond 403", "type": "main", "index": 0}])
dchain = ['Get Session', 'Detail Urls', 'Get Intervals', 'Build Detail', 'Respond Detail']
conn.update({a: {"main": [[{"node": b, "type": "main", "index": 0}]]} for a, b in zip(dchain, dchain[1:])})
conn['Detail?']['main'].insert(0, [{"node": "Get Session", "type": "main", "index": 0}])  # true → detail, false → full payload
# Executions would hold the key and personal data: don't keep them. Failures still alert via the Error Handler.
settings = {"executionOrder": "v1", "errorWorkflow": "psyVgPiGJoO5QOa4", "saveDataSuccessExecution": "none",
            "saveDataErrorExecution": "none", "saveManualExecutions": False, "saveExecutionProgress": False}
body = {"name": NAME, "nodes": nodes, "connections": conn, "settings": settings}

run = lambda *a: json.loads(subprocess.check_output([API, *a]))
existing = [w for w in run('list')['data'] if w['name'] == NAME]
res = run('update', existing[0]['id'], json.dumps(body)) if existing else run('create', json.dumps(body))
if not res.get('active'):
    run('activate', res['id'])
res = run('get', res['id'])
print(res['id'], res['name'], 'active' if res['active'] else 'INACTIVE', res['settings'].get('saveDataErrorExecution'))

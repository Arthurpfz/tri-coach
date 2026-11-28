#!/bin/sh
# Deploy app/web to Netlify (site croissant-coach) with the saved Netlify CLI token. Run on the VPS.
set -e
cd "$(dirname "$0")/web"
TOKEN=$(python3 -c "import json;c=json.load(open('/root/.config/netlify/config.json'));print(c['users'][c['userId']]['auth']['token'])")
ZIP=$(mktemp -u).zip
python3 -c "import shutil,sys;shutil.make_archive(sys.argv[1][:-4],'zip','.')" "$ZIP"
curl -sf -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/zip' --data-binary @"$ZIP" \
  https://api.netlify.com/api/v1/sites/42c7cf4c-de4e-4930-a42b-bc28a699b6e9/deploys | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['state'],d['ssl_url'])"
rm -f "$ZIP"

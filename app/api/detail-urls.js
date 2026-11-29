// Session detail: the Intervals.icu calls for this activity (Intervals.icu stays the source of truth; nothing is copied to our DB)
const s = $('Get Session').first().json;
const id = /^i\d+$/.test(String(s.intervals_id)) ? s.intervals_id : 'none';  // 'none' → 404, the page still shows the coach feedback
const ATHLETE = 'i492254';
const B = 'https://intervals.icu/api/v1';
const type = String(s.sport || '');
const fam = /swim/i.test(type) ? 'swim' : /run/i.test(type) ? 'run' : /ride/i.test(type) ? 'ride' : 'other';
const urls = [
  ['act', `${B}/activity/${id}?intervals=true`],
  ['streams', `${B}/activity/${id}/streams.json?types=time,distance,velocity_smooth,heartrate,watts,cadence,altitude,latlng,step_length`],
];
if (fam === 'ride') urls.push(['curve', `${B}/activity/${id}/power-curve.json`], ['season', `${B}/athlete/${ATHLETE}/power-curves.json?type=${encodeURIComponent(type)}&curves=1y`]);
// Swims: pool and open water are one sport in Intervals; compare a pool swim only with pool swims (open-water GPS + wetsuit gave a "1:09 /100m")
const only = fam === 'swim' ? '&filters=' + encodeURIComponent(JSON.stringify([{ field_id: 'type', value: [type] }])) : '';
if (fam === 'run' || fam === 'swim') urls.push(['curve', `${B}/activity/${id}/pace-curve.json`], ['season', `${B}/athlete/${ATHLETE}/pace-curves.json?type=${encodeURIComponent(type)}&curves=1y${only}`]);
return urls.map(([kind, url]) => ({ json: { kind, url } }));

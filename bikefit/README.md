# bikefit: aero position from a phone video

Measures an aero position on the trainer from a side-on video: torso, shoulder, elbow,
forearm, hip and knee angles per pedal stroke, head height, and a what-if model for
moving the arm pads and the saddle. First used 2026-12-13 on the Canyon + clip-ons setup.

## Film it

- Phone level, at hip height, square to the bike, 3–4 m away, zoomed 2×
  (less perspective than close up with the wide lens). Same spot every time: tape the floor.
- Bike level on the trainer: floor-to-axle height the same front and rear
  (each 1.7 cm the rear sits higher tips you 1° nose-down). Use a front riser if needed.
- 5 min warm-up, then 30–60 s at race effort and cadence, in race kit, aero the whole time.
- Optional, more accurate: small stickers on the shoulder (acromion), hip (greater trochanter),
  outside of the knee and ankle bone, elbow.
- Pad width needs a second video from the front; this tool only reads the side.

## Run it

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
# Linux only: MediaPipe needs libegl1 libgles2 (apt-get install -y libegl1 libgles2)
.venv/bin/python analyze.py ride.mov --out out --grid          # gridded frame to read the tyre width
.venv/bin/python analyze.py ride.mov --out out --wheel-px 226  # full run, ~3 min for 12 s of video
```

`--wheel-px` is the front tyre's outer diameter in pixels in the middle frame (from `out/grid.jpg`);
`--wheel-mm` defaults to 675 (700×28). Without it, angles still work; cm values and the what-if
model are skipped. Models download on first run (MediaPipe from Google storage, YOLO from GitHub).

Outputs in `--out`: `summary.json` (per-stroke values, medians, both models' medians, what-if grid),
`frames.csv` (every frame), `annotated.mp4`, `frame_top.jpg` / `frame_bottom.jpg`, `keypoints.npz`
(reuse with `--keypoints` to skip the pose step).

## What the numbers mean

| Metric | Definition | Reading |
|---|---|---|
| `shoulder` | hip–shoulder–elbow | ~90° is the common target with BikeFit-style landmarks (F.I.S.T. uses other landmarks and aims 80–85°). Above it = pads long. |
| `torso` | hip→shoulder above horizontal | Lower = more aero, costs power below some point (a 2021 study tested 12–24°). |
| `hip_closed` | smallest shoulder–hip–knee per stroke (top of stroke) | Falls as the torso drops; open it with the saddle forward, not only by raising the pads. |
| `knee_bottom` | largest hip–knee–ankle per stroke | 140–150° is the usual dynamic range (saddle height). |
| `elbow_ahead_of_shoulder_cm` | horizontal elbow–shoulder offset | Moves almost 1:1 with the pads' fore-aft position. |
| `head_above_shoulder_cm`, `neck` | ear vs shoulder | Head lifting shows here first. |

What-if model: the hip stays on the saddle, torso (hip→shoulder) and upper arm (shoulder→elbow)
keep their length, so moving the pads by (dx, dy) or the saddle forward by s puts the shoulder where
both lengths fit. First-order only: a real spine and shoulder blades also adapt.

## Accuracy

2D video from one side. Two pose models (MediaPipe heavy, YOLO11x-pose) are averaged; their
disagreement is reported (e.g. hip angle 41° vs 50° on the first video). Keypoints are joint centres,
not a fitter's skin landmarks, and published 2D pose errors run 3–12°. Treat absolute values as ±5°;
a change between two videos filmed the same way is more reliable than either value alone.
Camera roll is corrected frame to frame against the middle frame, which is assumed level.

## Licences

This code is MIT, like the rest of the repo. It uses [Ultralytics YOLO](https://github.com/ultralytics/ultralytics),
which is AGPL-3.0: check its terms before building the tool into something you distribute or host.

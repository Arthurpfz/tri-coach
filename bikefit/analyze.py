#!/usr/bin/env python3
"""Aero position analysis from a side-on video of a rider on a trainer.

    python analyze.py VIDEO --out OUTDIR [--wheel-px 226 --wheel-mm 675] [--grid]

What it does
  1. Pose on every frame with two models (MediaPipe Pose heavy + YOLO11x-pose) and
     averages them; their disagreement is reported as the measurement spread.
  2. Undoes camera roll frame by frame (ORB features on the scene, rider masked out),
     relative to the middle frame. Level the phone when filming: that frame is taken as level.
  3. Finds pedal strokes from the knee angle (max ~ bottom, min ~ top) and reports per
     stroke: knee at bottom/top, closed hip, torso, shoulder, elbow, forearm, head.
  4. What-if model for moving the arm pads and the saddle (rigid links: torso and upper arm
     keep their length, the hip stays on the saddle).
  5. Writes summary.json, frames.csv, an annotated H.264 video and key frames.

Scale: --wheel-px is the front tyre's outer diameter in pixels in the middle frame
(run once with --grid to get a gridded frame to read it from). Without it, distances
in cm and the what-if model are skipped; angles never need it.
"""
import argparse, csv, json, os, subprocess, sys, urllib.request
import numpy as np, cv2
from scipy.signal import savgol_filter, find_peaks

HERE = os.path.dirname(os.path.abspath(__file__))
MP_MODEL = os.path.join(HERE, "models", "pose_landmarker_heavy.task")
MP_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
          "pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task")
# keypoint indices per side: MediaPipe 33-point, COCO 17-point (YOLO)
MP_SIDE = {"L": dict(sh=11, el=13, wr=15, hip=23, kn=25, an=27, ear=7),
           "R": dict(sh=12, el=14, wr=16, hip=24, kn=26, an=28, ear=8)}
CO_SIDE = {"L": dict(sh=5, el=7, wr=9, hip=11, kn=13, an=15, ear=3),
           "R": dict(sh=6, el=8, wr=10, hip=12, kn=14, an=16, ear=4)}
JOINTS = ("ear", "sh", "el", "wr", "hip", "kn", "an")


def read_video(path):
    cap = cv2.VideoCapture(path)  # applies the phone's rotation flag
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frames = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        frames.append(f)
    if not frames:
        sys.exit(f"no frames read from {path}")
    return frames, fps


def run_pose(frames, fps):
    import mediapipe as mp
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision
    from ultralytics import YOLO
    if not os.path.exists(MP_MODEL):
        os.makedirs(os.path.dirname(MP_MODEL), exist_ok=True)
        print("downloading MediaPipe pose model…")
        urllib.request.urlretrieve(MP_URL, MP_MODEL)
    opts = vision.PoseLandmarkerOptions(
        base_options=mpt.BaseOptions(model_asset_path=MP_MODEL),
        running_mode=vision.RunningMode.VIDEO, num_poses=1)
    n, (h, w) = len(frames), frames[0].shape[:2]
    mpk = np.full((n, 33, 3), np.nan)  # x, y, visibility
    with vision.PoseLandmarker.create_from_options(opts) as det:
        for i, f in enumerate(frames):
            img = mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(f, cv2.COLOR_BGR2RGB))
            r = det.detect_for_video(img, int(i * 1000 / fps))
            if r.pose_landmarks:
                mpk[i] = [(p.x * w, p.y * h, p.visibility) for p in r.pose_landmarks[0]]
    yolo = YOLO(os.path.join(HERE, "models", "yolo11x-pose.pt") if os.path.exists(
        os.path.join(HERE, "models", "yolo11x-pose.pt")) else "yolo11x-pose.pt")
    cok = np.full((n, 17, 3), np.nan)
    for i, f in enumerate(frames):
        r = yolo(f, verbose=False)[0]
        if r.keypoints is not None and len(r.keypoints):
            k = int(r.boxes.conf.argmax())
            cok[i, :, :2] = r.keypoints.xy[k].cpu().numpy()
            cok[i, :, 2] = r.keypoints.conf[k].cpu().numpy()
    return mpk, cok


def fill_gaps(a):
    """Linear interpolation over frames where a model lost the rider."""
    a = a.copy()
    t = np.arange(len(a))
    for idx in np.ndindex(a.shape[1:]):
        col = a[(slice(None),) + idx]
        ok = np.isfinite(col)
        if ok.sum() >= 2 and not ok.all():
            col[~ok] = np.interp(t[~ok], t[ok], col[ok])
    return a


def camera_roll(frames, kps, ref):
    """Rotation (deg) and scale of each frame vs the reference frame, from the static scene."""
    orb, bf = cv2.ORB_create(4000), cv2.BFMatcher(cv2.NORM_HAMMING)

    def mask(i, shape):
        m = np.full(shape[:2], 255, np.uint8)
        p = kps[i][np.isfinite(kps[i]).all(1)]
        if len(p):
            x0, y0 = p.min(0) - 45
            x1, y1 = p.max(0) + 45
            m[int(max(y0, 0)):int(y1), int(max(x0, 0)):int(x1)] = 0
        return m

    gray = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in frames]
    kr, dr = orb.detectAndCompute(gray[ref], mask(ref, gray[ref].shape))
    rot, scale = np.zeros(len(frames)), np.ones(len(frames))
    for i, g in enumerate(gray):
        k, d = orb.detectAndCompute(g, mask(i, g.shape))
        if d is None or dr is None:
            continue
        m = [a for a, *b in bf.knnMatch(d, dr, k=2) if b and a.distance < 0.75 * b[0].distance]
        if len(m) < 12:
            continue
        A, _ = cv2.estimateAffinePartial2D(np.float32([kr[a.trainIdx].pt for a in m]),
                                           np.float32([k[a.queryIdx].pt for a in m]),
                                           method=cv2.RANSAC, ransacReprojThreshold=2.0)
        if A is not None:
            rot[i] = np.degrees(np.arctan2(A[1, 0], A[0, 0]))
            scale[i] = np.hypot(A[0, 0], A[1, 0])
    return rot, scale


def ang3(a, b, c):
    u, v = a - b, c - b
    cos = (u * v).sum(-1) / np.linalg.norm(u, axis=-1) / np.linalg.norm(v, axis=-1)
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def metrics(P, fwd, px_cm):
    """P: joint -> (n,2) image px. fwd: +1 if the rider faces +x, -1 if -x."""
    def rise(a, b):  # inclination of a->b above horizontal, b ahead of a
        return np.degrees(np.arctan2(a[:, 1] - b[:, 1], fwd * (b[:, 0] - a[:, 0])))
    m = dict(
        torso=rise(P["hip"], P["sh"]),
        shoulder=ang3(P["hip"], P["sh"], P["el"]),
        elbow=ang3(P["sh"], P["el"], P["wr"]),
        forearm=rise(P["el"], P["wr"]),
        # upper arm vs vertical, + = elbow ahead of the shoulder
        upper_arm_fwd=np.degrees(np.arctan2(fwd * (P["el"][:, 0] - P["sh"][:, 0]), P["el"][:, 1] - P["sh"][:, 1])),
        hip=ang3(P["sh"], P["hip"], P["kn"]),
        knee=ang3(P["hip"], P["kn"], P["an"]),
        neck=rise(P["sh"], P["ear"]),
    )
    if px_cm:
        m.update(
            head_above_shoulder_cm=(P["sh"][:, 1] - P["ear"][:, 1]) / px_cm,
            elbow_ahead_of_shoulder_cm=fwd * (P["el"][:, 0] - P["sh"][:, 0]) / px_cm,
            knee_elbow_cm=np.linalg.norm(P["kn"] - P["el"], axis=1) / px_cm,
        )
    return m


def strokes(knee):
    bdc, _ = find_peaks(knee, distance=10, prominence=25)
    tdc, _ = find_peaks(-knee, distance=10, prominence=25)
    return bdc, tdc


def per_stroke(M, bdc, fps):
    out = []
    for a, b in zip(bdc[:-1], bdc[1:]):
        s = slice(a, b)
        row = {"t": round(a / fps, 2), "start": int(a), "end": int(b),
               "knee_bottom": float(M["knee"][s].max()), "knee_top": float(M["knee"][s].min()),
               "hip_closed": float(M["hip"][s].min())}
        if "knee_elbow_cm" in M:
            row["knee_elbow_min_cm"] = float(M["knee_elbow_cm"][s].min())
        for q in ("torso", "shoulder", "elbow", "forearm", "upper_arm_fwd", "neck",
                  "head_above_shoulder_cm", "elbow_ahead_of_shoulder_cm"):
            if q in M:
                row[q] = float(np.median(M[q][s]))
        out.append(row)
    return out


def what_if(P, fwd, px_cm, frames_idx, hip_closed_now):
    """Rigid-link model: move the pads (elbow) by dx/dy cm and the saddle (hip) by s cm."""
    med = {k: np.median(P[k][frames_idx], 0) / px_cm for k in ("hip", "sh", "el")}
    rf = lambda p: np.array([fwd * (p[0] - med["hip"][0]), -(p[1] - med["hip"][1])])  # x fwd, y up
    H, S, E = rf(med["hip"]), rf(med["sh"]), rf(med["el"])
    T, U = np.linalg.norm(S - H), np.linalg.norm(S - E)

    def solve(dx, dy, s):
        h, e = H + [s, 0], E + [dx, dy]
        d = np.linalg.norm(e - h)
        a = (T * T - U * U + d * d) / (2 * d)
        base = h + a * (e - h) / d
        perp = np.array([-(e - h)[1], (e - h)[0]]) / d
        k = np.sqrt(max(T * T - a * a, 0))
        sh = max(base + k * perp, base - k * perp, key=lambda p: p[1])
        torso = np.degrees(np.arctan2(sh[1] - h[1], sh[0] - h[0]))
        return torso, float(ang3(h, sh, e)), float(e[0] - sh[0])

    t0, *_ = solve(0, 0, 0)
    grid = []
    for s in (0, 1, 2):
        for dx in range(-4, 3):
            for dy in range(-2, 3):
                torso, shoulder, ahead = solve(dx, dy, s)
                # hip angle follows the torso; a saddle move forward also rotates the thigh
                # forward about the pedal (~femur 45 cm): +s/45 rad
                hip = hip_closed_now + (torso - t0) + np.degrees(s / 45.0)
                grid.append(dict(saddle_fwd_cm=s, pad_fwd_cm=dx, pad_up_cm=dy, torso=round(torso, 1),
                                 shoulder=round(shoulder, 1), elbow_ahead_cm=round(ahead, 1),
                                 hip_closed=round(hip, 1)))
    return {"torso_len_cm": round(float(T), 1), "upper_arm_len_cm": round(float(U), 1),
            "rider_frame_cm": {"hip": H.tolist(), "shoulder": S.tolist(), "elbow": E.tolist()},
            "grid": grid}


def draw(frame, P, i, M, fwd):
    f = frame.copy()
    pt = lambda k: tuple(int(round(c)) for c in P[k][i])
    col = {"body": (255, 255, 255), "arm": (26, 122, 255), "leg": (232, 179, 79)}
    for a, b, c in (("ear", "sh", "body"), ("sh", "hip", "body"), ("sh", "el", "arm"), ("el", "wr", "arm"),
                    ("hip", "kn", "leg"), ("kn", "an", "leg")):
        cv2.line(f, pt(a), pt(b), (0, 0, 0), 5, cv2.LINE_AA)
        cv2.line(f, pt(a), pt(b), col[c], 2, cv2.LINE_AA)
    for k in JOINTS:
        cv2.circle(f, pt(k), 4, (0, 0, 0), -1, cv2.LINE_AA)
        cv2.circle(f, pt(k), 3, (255, 255, 255), -1, cv2.LINE_AA)
    lines = [f"torso {M['torso'][i]:.0f}", f"shoulder {M['shoulder'][i]:.0f}", f"hip {M['hip'][i]:.0f}",
             f"knee {M['knee'][i]:.0f}", f"elbow {M['elbow'][i]:.0f}"]
    for j, s in enumerate(lines):
        y = 28 + 24 * j
        cv2.putText(f, s, (12, y), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 4, cv2.LINE_AA)
        cv2.putText(f, s, (12, y), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1, cv2.LINE_AA)
    return f


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--out", default="out")
    ap.add_argument("--wheel-px", type=float, help="front tyre outer diameter in px (middle frame)")
    ap.add_argument("--wheel-mm", type=float, default=675, help="tyre outer diameter, 700x28 ~ 675-680")
    ap.add_argument("--grid", action="store_true", help="only save a gridded middle frame to read --wheel-px")
    ap.add_argument("--keypoints", help="reuse a keypoints.npz from an earlier run (skips pose)")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    frames, fps = read_video(a.video)
    n, ref = len(frames), len(frames) // 2
    h, w = frames[0].shape[:2]

    if a.grid:
        g = cv2.resize(frames[ref], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        for x in range(0, w, 25):
            cv2.line(g, (2 * x, 0), (2 * x, 2 * h), (0, 160, 0), 1)
            if x % 50 == 0:
                cv2.putText(g, str(x), (2 * x + 2, 16), 0, 0.5, (0, 0, 255), 1)
        for y in range(0, h, 25):
            cv2.line(g, (0, 2 * y), (2 * w, 2 * y), (0, 160, 0), 1)
            if y % 50 == 0:
                cv2.putText(g, str(y), (2, 2 * y - 3), 0, 0.5, (0, 0, 255), 1)
        cv2.imwrite(os.path.join(a.out, "grid.jpg"), g)
        print("wrote", os.path.join(a.out, "grid.jpg"), "(grid every 25 px; read the front tyre's outer width)")
        return

    if a.keypoints:
        z = np.load(a.keypoints)
        mpk, cok = z["mediapipe"], z["yolo"]
    else:
        mpk, cok = run_pose(frames, fps)
        np.savez(os.path.join(a.out, "keypoints.npz"), mediapipe=mpk, yolo=cok)
    mpk, cok = fill_gaps(mpk), fill_gaps(cok)

    side = "L" if np.nanmean(mpk[:, list(MP_SIDE["L"].values()), 2]) >= \
        np.nanmean(mpk[:, list(MP_SIDE["R"].values()), 2]) else "R"
    rot, scale = camera_roll(frames, np.concatenate([mpk[..., :2], cok[..., :2]], 1), ref)

    def joints(src, idx):
        P = {k: src[:, j, :2].astype(float) for k, j in idx.items()}
        th = np.radians(-rot)[:, None]
        c, s = np.cos(th), np.sin(th)
        for k, v in P.items():  # undo roll about the image centre
            x, y = v[:, :1] - w / 2, v[:, 1:] - h / 2
            P[k] = np.hstack([c * x - s * y + w / 2, s * x + c * y + h / 2])
        return P

    Pm, Pc = joints(mpk, MP_SIDE[side]), joints(cok, CO_SIDE[side])
    win = min(7, n - (1 - n % 2))
    sm = lambda v: savgol_filter(v, win, 2, axis=0)
    P = {k: sm((Pm[k] + Pc[k]) / 2) for k in JOINTS}
    fwd = 1 if np.median(P["wr"][:, 0] - P["hip"][:, 0]) > 0 else -1
    px_cm = a.wheel_px / (a.wheel_mm / 10) if a.wheel_px else None

    M = metrics(P, fwd, px_cm)
    Mm = metrics({k: sm(v) for k, v in Pm.items()}, fwd, px_cm)
    Mc = metrics({k: sm(v) for k, v in Pc.items()}, fwd, px_cm)
    bdc, tdc = strokes(M["knee"])
    if len(bdc) < 3:
        sys.exit("fewer than 3 pedal strokes found: film at least 10 s of steady pedalling, side-on")
    S, Sm, Sc = per_stroke(M, bdc, fps), per_stroke(Mm, bdc, fps), per_stroke(Mc, bdc, fps)

    keys = [k for k in S[0] if k not in ("t", "start", "end")]
    summ = {}
    for k in keys:
        v = np.array([r[k] for r in S])
        summ[k] = {"median": round(float(np.median(v)), 1), "min": round(float(v.min()), 1),
                   "max": round(float(v.max()), 1),
                   "mediapipe": round(float(np.median([r[k] for r in Sm])), 1),
                   "yolo": round(float(np.median([r[k] for r in Sc])), 1)}
    out = {"video": os.path.basename(a.video), "fps": fps, "frames": n, "side_seen": side,
           "faces": "+x" if fwd > 0 else "-x", "cadence_rpm": round(60 * fps / float(np.median(np.diff(bdc))), 0),
           "camera_roll_deg": [round(float(rot.min()), 2), round(float(rot.max()), 2)],
           "px_per_cm": px_cm, "summary": summ, "strokes": S}
    fr = np.arange(bdc[0], bdc[-1])
    if px_cm:
        out["what_if"] = what_if(P, fwd, px_cm, fr, summ["hip_closed"]["median"])

    # key frames: the stroke bottom and top closest to the median posture
    mid = len(bdc) // 2
    key = {"bottom": int(bdc[mid]), "top": int(tdc[np.argmin(abs(tdc - bdc[mid]))]) if len(tdc) else int(bdc[mid])}
    out["key_frames"] = key
    for name, i in key.items():
        cv2.imwrite(os.path.join(a.out, f"frame_{name}.jpg"), draw(frames[i], P, i, M, fwd),
                    [cv2.IMWRITE_JPEG_QUALITY, 92])
        cv2.imwrite(os.path.join(a.out, f"raw_{name}.jpg"), frames[i], [cv2.IMWRITE_JPEG_QUALITY, 92])

    with open(os.path.join(a.out, "frames.csv"), "w", newline="") as fh:
        wr = csv.writer(fh)
        cols = list(M)
        wr.writerow(["frame", "t"] + cols + [f"{j}_{c}" for j in JOINTS for c in "xy"])
        for i in range(n):
            wr.writerow([i, round(i / fps, 3)] + [round(float(M[c][i]), 2) for c in cols] +
                        [round(float(P[j][i][q]), 1) for j in JOINTS for q in (0, 1)])
    json.dump(out, open(os.path.join(a.out, "summary.json"), "w"), indent=1)

    # annotated video (H.264 through ffmpeg when available, so browsers play it)
    tmp = os.path.join(a.out, "_annotated.avi")
    vw = cv2.VideoWriter(tmp, cv2.VideoWriter_fourcc(*"MJPG"), fps, (w, h))
    for i, f in enumerate(frames):
        vw.write(draw(f, P, i, M, fwd))
    vw.release()
    mp4 = os.path.join(a.out, "annotated.mp4")
    try:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-crf", "26", "-movflags", "+faststart", mp4], check=True)
        os.remove(tmp)
    except (OSError, subprocess.CalledProcessError):
        print("ffmpeg not available: kept", tmp)

    print(f"{len(S)} strokes, ~{out['cadence_rpm']:.0f} rpm, side seen: {side}")
    print(f"{'metric':28s} {'median':>7s} {'min':>6s} {'max':>6s} {'MP':>6s} {'YOLO':>6s}")
    for k, v in summ.items():
        print(f"{k:28s} {v['median']:7.1f} {v['min']:6.1f} {v['max']:6.1f} {v['mediapipe']:6.1f} {v['yolo']:6.1f}")
    print("wrote", a.out)


if __name__ == "__main__":
    main()

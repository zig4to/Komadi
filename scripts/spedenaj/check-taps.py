"""Ali natapkani časi delov sovpadajo z zvokom? (skill spedenaj, korak 5)

  node --env-file=.env.local scripts/spedenaj/song.mjs dump <id> > dump.txt
  python scripts/spedenaj/check-taps.py <videoId> dump.txt [mapa z že prenesenim zvokom]

Za vsak del poišče zamik d (s), pri katerem se časi najbolje ujemajo z:
  bas       = začetek osnovnega (basovskega) tona akorda,
  harmonija = menjava tonov prejšnjega akorda v tone naslednjega.
d < 0: akord zazveni pred zapisanim časom (oznaka zamuja). Ocena v oklepaju; "?" = premalo jasno,
takrat o zamiku odloči posluh. Vključen je samo zapisani čas t, brez zamika dela (offset).
"""
import os
import re
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audio as au

PC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}
HOP = 128


def root(ch: str) -> int:
    return PC[re.match(r"[A-G][#b]?", ch).group()]


def triad(ch: str) -> np.ndarray:
    head = ch.split("/")[0]
    rest = re.sub(r"^[A-G][#b]?", "", head)
    ints = [0, 7] if rest == "5" else [0, 3 if re.match(r"m(?!aj)", rest) else 4, 7]
    v = np.zeros(12)
    v[[(root(head) + k) % 12 for k in ints]] = 1
    return v / np.linalg.norm(v)


def bass_rise(x: np.ndarray):
    win = int(0.12 * au.SR)
    n = (len(x) - win) // HOP
    f = np.fft.rfftfreq(4096, 1 / au.SR)
    masks = []
    for p in range(12):
        m = np.zeros(len(f), bool)
        for o in (-3, -2, -1):
            f0 = 440 * 2 ** ((p - 9) / 12 + o)
            if 60 < f0 < 270:
                m |= abs(f - f0) < f0 * 0.025 + 1
        masks.append(m)
    fr = np.lib.stride_tricks.sliding_window_view(x, win)[::HOP][:n]
    e = np.zeros((n, 12))
    for b in range(0, n, 4000):
        spec = np.abs(np.fft.rfft(fr[b : b + 4000] * np.hanning(win), 4096, axis=1))
        for p in range(12):
            e[b : b + 4000, p] = spec[:, masks[p]].sum(1)
    lg = np.log(e + np.percentile(e, 30) * 0.5 + 1e-9)
    g = int(0.04 * au.SR / HOP)
    rise = np.zeros_like(e)
    rise[g:-g] = np.clip(lg[2 * g :] - lg[: -2 * g], 0, 2)
    return rise, (np.arange(n) * HOP + win / 2) / au.SR


def main():
    vid, dump = sys.argv[1], sys.argv[2]
    secs: dict[str, list] = {}
    for line in open(dump, encoding="utf-8"):
        for ch, sec, mm, ss in re.findall(r"\d+:(\S+?)\(([^@)]+)@(\d+):([\d.]+)\)", line):
            if re.match(r"[A-G]", ch):
                secs.setdefault(sec, []).append((int(mm) * 60 + float(ss), ch))
    folder = sys.argv[3] if len(sys.argv) > 3 else None
    have = [f for f in os.listdir(folder) if f.startswith(vid)] if folder else []
    if have:
        x = au.decode(os.path.join(folder, have[0]))
    else:
        with tempfile.TemporaryDirectory(prefix="spedenaj-") as tmp:
            x = au.decode(au.download(vid, tmp)[0])
    rise, rt = bass_rise(x)
    c, ct = au.chroma_frames(x, 512, 4096)
    c = np.sqrt(c)
    c /= np.linalg.norm(c, axis=1, keepdims=True) + 1e-6
    cum = np.vstack([np.zeros(12), np.cumsum(c, 0)])
    mean = lambda a, b: (lambda v: v / (np.linalg.norm(v) + 1e-9))(cum[np.searchsorted(ct, b)] - cum[np.searchsorted(ct, a)])
    ds = np.round(np.arange(-1.0, 1.01, 0.02), 2)
    zero = int(np.abs(ds).argmin())
    for sec, pts in secs.items():
        pts.sort()
        b = np.mean([np.interp(t + ds, rt, rise[:, root(ch.split("/")[-1])]) for t, ch in pts], 0)
        ch = [(p[0], q[1], p[1]) for q, p in zip(pts, pts[1:]) if root(p[1]) != root(q[1]) and p[0] - q[0] > 0.9]
        h = np.array([np.mean([(mean(t + d, t + d + 0.8) - mean(t + d - 0.8, t + d)) @ (triad(new) - triad(old)) for t, old, new in ch]) if ch else 0 for d in ds])
        i, k = int(b.argmax()), int(h.argmax())
        sb = "" if len(pts) >= 6 and b[i] >= 0.5 else "?"
        sh = "" if len(ch) >= 5 and h[k] >= 0.1 else "?"
        print(f"{sec:14s} {len(pts):3d} akordov | bas {ds[i]:+.2f}{sb} ({b[i]:.2f}, pri 0: {b[zero]:.2f}) | harmonija {ds[k]:+.2f}{sh} ({h[k]:.2f}, pri 0: {h[zero]:.2f}; menjav {len(ch)})")


main()

"""Uradni takti (UG Official) → časi na posnetku + razsodnik med viri akordov.

Takte iz uradne tablature (akordi po taktih in tempo vsakega dela) poravna s kromagramom posnetka, tudi če se
tempo med skladbo menja (audio.py ima eno samo mrežo). Izpiše čas vsakega takta in oceni sporna mesta.

  <venv>/Scripts/python scripts/spedenaj/align-official.py <videoId> takti.json --out casi.json

takti.json: { "sections": [ { "name": "Chorus 1", "bpm": 119, "beats": 4,
                "bars": ["A5", "C5", "A5 A5 A5 D5", "E5"] } ],     žetoni se enakomerno razdelijo po udarcih; N = ni akorda
              "checks": [ { "name": "zadnji udarec", "at": [[64, 4]], "len": 1, "options": ["G5 F#5", "G#5 F#5"] } ] }
   at = [takt od 1, udarec od 1]; več mest se povpreči; len = število udarcev; options razdeli po polovicah udarcev.
"""
import importlib.util, json, os, re, sys, tempfile
import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("spedenaj_audio", os.path.join(here, "audio.py"))
au = importlib.util.module_from_spec(spec); spec.loader.exec_module(au)

PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11, "H": 11}
KIND = {"": [0, 4, 7], "m": [0, 3, 7], "5": [0, 7], "7": [0, 4, 7, 10], "m7": [0, 3, 7, 10], "maj7": [0, 4, 7, 11],
        "sus2": [0, 2, 7], "sus4": [0, 5, 7], "add9": [0, 2, 4, 7], "dim": [0, 3, 6], "6": [0, 4, 7, 9]}


def tmpl(name):
    v = np.zeros(12)
    if name == "N":
        return np.ones(12) / np.sqrt(12)
    m = re.match(r"^([A-H])([#b]?)([^/]*)(?:/([A-H])([#b]?))?$", name)
    if not m or m[3] not in KIND:
        raise SystemExit(f"neznan akord: {name}")
    acc = {"#": 1, "b": -1, "": 0, None: 0}
    r = PC[m[1]] + acc[m[2]]
    for i in KIND[m[3]]:
        v[(r + i) % 12] = 1
    if m[4]:
        v[(PC[m[4]] + acc[m[5]]) % 12] = 1.2
    return v / np.linalg.norm(v)


def main():
    vid, path = sys.argv[1], sys.argv[2]
    out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    data = json.load(open(path, encoding="utf-8"))
    beats, bars = [], []
    for s in data["sections"]:
        n = s.get("beats", 4)
        for b in s["bars"]:
            toks = b.split()
            bars.append({"bar": len(bars) + 1, "section": s["name"], "chords": b, "first": len(beats)})
            for k in range(n):
                beats.append((tmpl(toks[k * len(toks) // n]), 60 / s["bpm"], k == 0))
    with tempfile.TemporaryDirectory(prefix="spedenaj-") as folder:
        f, meta = au.download(vid, folder)
        x = au.decode(f)
    c, ct = au.chroma_frames(x)
    c = c / (np.linalg.norm(c, axis=1, keepdims=True) + 1e-6)
    flux, _, fps = au.onset_envelope(x)
    flux = flux / (np.percentile(flux, 98) + 1e-9)
    G = 0.02
    n = int(len(x) / au.SR / G)
    t = np.arange(n) * G
    cum = np.vstack([np.zeros(12), np.cumsum([np.interp(t, ct, c[:, k]) for k in range(12)], axis=1).T])
    on = np.interp(t, np.arange(len(flux)) / fps, np.minimum(flux, 1.5))
    on = np.maximum(on, np.maximum(np.roll(on, 1), np.roll(on, -1)))
    # DP: konec udarca b je začetek b+1; dolžina udarca največ ±6 % od zapisanega tempa.
    score = np.where(t < 25, 0.0, -1e9)
    back = []
    for v, d, down in beats:
        best, arg = np.full(n, -1e9), np.zeros(n, int)
        for L in range(int(round(d * 0.94 / G)), int(round(d * 1.06 / G)) + 1):
            seg = cum[L:n] - cum[: n - L]
            sim = (seg @ v) / (np.linalg.norm(seg, axis=1) + 1e-9)
            s = score[: n - L] + sim + (0.12 if down else 0.06) * on[: n - L] - 25 * ((L * G - d) / d) ** 2
            better = s > best[L:n]
            best[L:n] = np.where(better, s, best[L:n]); arg[L:n] = np.where(better, L, arg[L:n])
        score = best; back.append(arg)
    e = int(np.argmax(score)); ends = [e]
    for a in reversed(back):
        e -= a[e]; ends.append(e)
    bt = np.array(ends[::-1]) * G

    def chroma(a, b):
        i, j = int(a / G), max(int(a / G) + 1, int(b / G))
        return cum[min(j, n)] - cum[i]

    prev = None
    for b in bars:
        b["t"] = round(float(bt[b["first"]]), 2)
        if b["section"] != prev:
            print(f"{b['bar']:4d}  {int(b['t'] // 60)}:{b['t'] % 60:05.2f}  {b['section']}"); prev = b["section"]
    print(f"konec {bt[-1]:.2f} s od {len(x) / au.SR:.2f} s; povprečno ujemanje {score.max() / len(beats):.3f}")
    for ck in data.get("checks", []):
        length = ck.get("len", 4); parts = 2 * length
        acc = np.zeros((parts, 12))
        for bar, beat in ck["at"]:
            i = bars[bar - 1]["first"] + beat - 1
            for p in range(parts):
                a = bt[i + p // 2]; z = bt[i + p // 2 + 1]; h = (z - a) / 2
                q = chroma(a + (p % 2) * h, a + (p % 2 + 1) * h); acc[p] += q / (np.linalg.norm(q) + 1e-9)
        res = []
        for o in ck["options"]:
            toks = o.split()
            s = np.mean([(acc[p] / np.linalg.norm(acc[p])) @ tmpl(toks[p * len(toks) // parts]) for p in range(parts)])
            res.append((round(float(s), 3), o))
        tot = acc.sum(0); tot = tot / tot.max(); order = np.argsort(-tot)[:7]
        print(f"* {ck['name']}: " + " | ".join(f"{o} {s}" for s, o in sorted(res, reverse=True)))
        print("     toni: " + " ".join(f"{au.NAMES[k]}={tot[k]:.2f}" for k in order))
    if out:
        json.dump({"videoId": vid, "bars": [{k: b[k] for k in ("bar", "t", "section", "chords")} for b in bars], "end": float(bt[-1]),
                   "beats": [round(float(v), 2) for v in bt]}, open(out, "w", encoding="utf-8"), ensure_ascii=False)


main()

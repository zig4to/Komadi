// Zamrzne preverjene skladbe (verified_player_at), ki še nimajo synced_lines.frozen —
// isto, kar naredi ChordsViewer.tsx (freezePlayer(false)) ob prvem predvajanju:
// synced_lines = { videoId, frozen: true, points: [{ t, end, line, key }] } iz trenutnih
// časov (shranjenih, prestavljenih z remapLines, ali LRCLIB, izbran po dolžini videa),
// ključi na synced_chords, preferred_video_id = zaklenjen posnetek.
//
//   node --env-file=.env.local scripts/freeze-verified.mjs [--id <song_id>] [--write]
//
// Brez --write samo izpiše; z --write shrani staro vrstico v backups/freeze/.

import { createJiti } from "jiti";
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

globalThis.window ??= { localStorage: { getItem: () => null, setItem: () => {} } };

const root = fileURLToPath(new URL("..", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": `${root}src` } });
const { parseChords, splitDescription } = await jiti.import("../src/lib/chords.ts");
const { fetchLrcCandidates, pickBestCandidate, alignLyrics, lineKey, remapLines, manualSyncPoints } =
  await jiti.import("../src/lib/syncedLyrics.ts");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Manjka NEXT_PUBLIC_SUPABASE_URL ali SUPABASE_SERVICE_ROLE_KEY (--env-file=.env.local).");
const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
const write = process.argv.includes("--write");
const idArg = process.argv.includes("--id") ? process.argv[process.argv.indexOf("--id") + 1] : null;

const r3 = (x) => Math.round(x * 1000) / 1000;
const youTubeId = (u) => u?.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([\w-]{11})/)?.[1] ?? null;

async function videoDuration(id) {
  const res = await fetch(`https://www.youtube.com/watch?v=${id}`, { headers: { "Accept-Language": "en" } });
  const html = await res.text();
  const m = html.match(/"lengthSeconds":"(\d+)"/);
  return m ? Number(m[1]) : 0;
}

const filter = idArg ? `id=eq.${idArg}` : "verified_player_at=not.is.null";
const res = await fetch(
  `${url}/rest/v1/songs?${filter}&select=id,title,author,chords_text,synced_lines,synced_chords,preferred_video_id,youtube_url,lrc_offsets,verified_player_at`,
  { headers },
);
if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
const songs = (await res.json()).filter((s) => s.verified_player_at && !s.synced_lines?.frozen);
console.log(`${songs.length} preverjenih skladb brez zamrznjenih časov${write ? "" : " (poskusno, brez --write)"}\n`);

let failed = 0;
for (const s of songs) {
  const name = `${s.author} - ${s.title}`;
  const body = splitDescription(parseChords(s.chords_text ?? "")).body;
  const withKey = (p) => {
    const k = lineKey(body[p.line]);
    return k ? { ...p, key: k } : p;
  };
  // Zaklenjen posnetek: kot ChordsViewer (synced_lines.videoId, sicer preferred_video_id).
  const videoId = s.synced_lines?.videoId ?? s.preferred_video_id ?? youTubeId(s.youtube_url);
  if (!videoId) {
    console.log(`✗ ${name}: ni posnetka`);
    failed++;
    continue;
  }
  let points;
  let source;
  if (s.synced_lines?.points?.length) {
    const r = remapLines(s.synced_lines.points, body);
    if (!r.ok) {
      console.log(`✗ ${name}: shranjenih vrstic ni več najti (remapLines) — preskočeno`);
      failed++;
      continue;
    }
    points = manualSyncPoints(r.points);
    source = `shranjeni časi${r.changed ? " (prestavljeni)" : ""}`;
  } else {
    const cands = await fetchLrcCandidates(s.id, s.title, s.author);
    const duration = await videoDuration(videoId);
    const c = cands.length ? pickBestCandidate(cands, duration, body) : null;
    if (!c) {
      console.log(`✗ ${name}: LRCLIB nima besedila s časi`);
      failed++;
      continue;
    }
    const aligned = alignLyrics(c.lines, body);
    points = aligned.points;
    source = `LRCLIB "${c.album}" ${c.duration} s (video ${duration} s), povezanih ${aligned.matched}/${c.lines.filter((l) => l.text).length}`;
  }
  if (!points.length) {
    console.log(`✗ ${name}: ni točk`);
    failed++;
    continue;
  }
  const synced_lines = {
    videoId,
    frozen: true,
    points: points.map((p) => withKey({ t: r3(p.time), end: r3(p.end), line: p.lineIndex })),
  };
  const patch = { synced_lines, preferred_video_id: videoId };
  if (s.synced_chords?.sections) {
    patch.synced_chords = {
      ...s.synced_chords,
      sections: s.synced_chords.sections.map((sec) => ({ ...sec, points: remapLines(sec.points, body).points.map(withKey) })),
    };
  }
  const offset = s.lrc_offsets?.[videoId] ?? 0;
  console.log(`✓ ${name}: ${synced_lines.points.length} točk, ${source}, video ${videoId}, zamik ${offset} s${patch.synced_chords ? `, akordi ${patch.synced_chords.sections.length} del(ov)` : ""}`);
  if (!write) continue;
  mkdirSync(`${root}backups/freeze`, { recursive: true });
  writeFileSync(`${root}backups/freeze/${s.id}-${Date.now()}.json`, JSON.stringify(s, null, 2));
  const up = await fetch(`${url}/rest/v1/songs?id=eq.${s.id}`, { method: "PATCH", headers, body: JSON.stringify(patch) });
  if (!up.ok) {
    console.log(`  ! zapis ni uspel: ${up.status} ${await up.text()}`);
    failed++;
  }
}
process.exitCode = failed ? 1 : 0;

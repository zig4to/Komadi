// Zapolni songs.backdrop_video = { videoId, offset } za preverjene skladbe: uradni
// video (ali live, če uradnega ni; nikoli lyric/audio), ki ga pregledovalnik akordov
// na računalniku prosojno predvaja levo od besedila. offset = koliko sekund je video
// pred zaklenjenim posnetkom (ocena iz razlike dolžin: daljši video = daljši uvod).
// Če je uradni video že zaklenjeni posnetek, je videoId enak in predvajalnik uporabi
// isti predvajalnik (brez drugega).
//
// Uporaba:
//   node --env-file=.env.local scripts/fill-backdrop-videos.mjs [--id <id>] --preview out.json
//   node --env-file=.env.local scripts/fill-backdrop-videos.mjs --write --from out.json
//   (brez --id: preverjene, odobrene skladbe brez backdrop_video, v paketih)

import fs from "node:fs";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const apiKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !apiKey) {
  console.error("Manjkata NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (glej .env.local).");
  process.exit(1);
}
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const idArg = arg("--id");
const previewFile = arg("--preview");
const fromFile = arg("--from");
const write = args.includes("--write");

const headers = { apikey: apiKey, Authorization: `Bearer ${apiKey}` };
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const BATCH = 15;
const PAUSE_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function patch(id, value) {
  const res = await fetch(`${supabaseUrl}/rest/v1/songs?id=eq.${id}`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ backdrop_video: value }),
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
}

if (write) {
  if (!fromFile) throw new Error("--write potrebuje --from <json>");
  const picks = JSON.parse(fs.readFileSync(fromFile, "utf8"));
  let n = 0;
  for (const p of picks) {
    if (!p.pick) continue;
    await patch(p.id, { videoId: p.pick.id, offset: p.offset ?? 0 });
    n++;
  }
  console.log(`Zapisano: ${n}`);
  process.exit(0);
}

const seconds = (t) => (t ? t.split(":").reduce((a, p) => a * 60 + Number(p), 0) : 0);
const norm = (s) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/đ/g, "d").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

async function fetchText(url) {
  const waits = [5_000, 15_000, 30_000];
  for (let a = 0; ; a++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en" } });
      if (!res.ok) throw new Error(`YouTube ${res.status}`);
      return await res.text();
    } catch (e) {
      if (a >= waits.length) throw e;
      await sleep(waits[a]);
    }
  }
}

async function search(q) {
  const html = await fetchText(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) throw new Error("ytInitialData ni najden");
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== "object") return;
    if (o.videoRenderer) {
      const v = o.videoRenderer;
      const badges = JSON.stringify(v.ownerBadges ?? []);
      out.push({
        id: v.videoId,
        title: v.title?.runs?.[0]?.text ?? "",
        channel: v.ownerText?.runs?.[0]?.text ?? "",
        length: seconds(v.lengthText?.simpleText),
        artistBadge: /OFFICIAL_ARTIST/.test(badges),
        verified: /VERIFIED/.test(badges),
      });
    }
    for (const k in o) walk(o[k]);
  })(JSON.parse(m[1]));
  return out;
}

async function videoLength(id) {
  const html = await fetchText(`https://www.youtube.com/watch?v=${id}`);
  const m = html.match(/"lengthSeconds":"(\d+)"/);
  return m ? Number(m[1]) : null;
}

const BAD = /lyric|lyrics|letra|testo|tekst|besedilo|karaoke|cover|reaction|remix|tutorial|lesson|how to play|chords|8d|slowed|sped up|instrumental|official audio|\baudio\b|visuali[sz]er|nightcore|guitar|bass|drum|piano/i;
const OFFICIAL = /official (music )?video|official hd video|music video|official video|uradni (video|spot)|videospot|\bspot\b|\(video\)|\[video\]|official clip|videoclip|video clip/i;
const LIVE = /\blive\b|concert|koncert|uživo|uzivo|unplugged|session/i;

function score(c, song) {
  const t = norm(c.title);
  const words = norm(song.title.replace(/\(.*?\)/g, "")).split(" ").filter((w) => w.length > 1);
  const hit = words.filter((w) => t.includes(w)).length / Math.max(1, words.length);
  if (hit < 0.6) return null;
  if (BAD.test(c.title) || / - topic$/i.test(c.channel)) return null;
  if (!c.length || c.length > 9 * 60) return null;
  const ch = norm(c.channel);
  const author = /^ccr$/i.test(song.author.trim()) ? "Creedence Clearwater Revival" : song.author;
  const authorWords = norm(author).split(" ").filter((w) => w.length > 2 && w !== "the");
  const inTitle = authorWords.some((w) => t.includes(w));
  const inChannel = authorWords.some((w) => ch.includes(w));
  // Izvajalec mora biti v naslovu ali imenu kanala (sicer priredba drugega izvajalca).
  if (!inTitle && !inChannel) return null;
  const channelIsArtist = (c.artistBadge && inTitle) || (/vevo/.test(ch) && inChannel) || inChannel;
  let s = 0;
  const official = OFFICIAL.test(c.title);
  const live = LIVE.test(c.title);
  // Vrstni red: uradni video, nato live (tudi s tujega kanala), nato drug video izvajalca.
  if (official && !live) s += 10;
  else if (live) s += 5;
  if (channelIsArtist) s += 2;
  return { s, official, live, channelIsArtist };
}

const filter = idArg
  ? `id=eq.${idArg}`
  : "verified_player_at=not.is.null&review_pending=eq.false&backdrop_video=is.null";
const res = await fetch(
  `${supabaseUrl}/rest/v1/songs?select=id,title,author,preferred_video_id,synced_lines&${filter}&order=title.asc`,
  { headers },
);
if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
const songs = await res.json();
console.log(`Skladb: ${songs.length}`);

const out = [];
for (const [i, song] of songs.entries()) {
  if (i > 0 && i % BATCH === 0) {
    if (previewFile) fs.writeFileSync(previewFile, JSON.stringify(out, null, 1));
    console.log(`Pavza ${PAUSE_MS / 1000}s …`);
    await sleep(PAUSE_MS);
  }
  const locked = song.synced_lines?.videoId ?? song.preferred_video_id ?? null;
  try {
    const results = await search(`${/^ccr$/i.test(song.author.trim()) ? "Creedence Clearwater Revival" : song.author} ${song.title} official video`);
    const ranked = results
      .slice(0, 15)
      .map((c) => ({ c, r: score(c, song) }))
      .filter((x) => x.r && (x.r.official || x.r.live || x.r.channelIsArtist))
      .sort((a, b) => b.r.s - a.r.s);
    const best = ranked[0];
    let offset = 0;
    let lockedLen = null;
    if (best && locked && best.c.id !== locked) {
      lockedLen = results.find((r) => r.id === locked)?.length || (await videoLength(locked));
      await sleep(800);
      if (lockedLen && !best.r.live) {
        const d = best.c.length - lockedLen;
        offset = d > 2 ? d : 0;
      }
    }
    out.push({
      id: song.id,
      song: `${song.author} – ${song.title}`,
      locked,
      lockedLen,
      pick: best ? { ...best.c, score: best.r.s, live: best.r.live, official: best.r.official } : null,
      offset,
      alts: ranked.slice(1, 4).map((x) => `${x.c.id} ${x.c.title} [${x.c.channel}]`),
    });
    console.log(
      best
        ? `✓ ${song.author} – ${song.title}: ${best.c.title} [${best.c.channel}] ${best.c.id === locked ? "(= zaklenjen)" : `off ${offset}`}`
        : `– ${song.author} – ${song.title}: ni uradnega videa`,
    );
  } catch (e) {
    console.log(`✗ ${song.author} – ${song.title}: ${e.message}`);
  }
  await sleep(1_000);
}
if (previewFile) fs.writeFileSync(previewFile, JSON.stringify(out, null, 1));
console.log(`Končano: ${out.filter((o) => o.pick).length}/${songs.length} z videom`);

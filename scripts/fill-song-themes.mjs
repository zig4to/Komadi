// Tema skladbe (songs.song_theme = { image }): poišče ovitek albuma za preverjene
// skladbe knjižnice brez teme. Najprej Spotify (iskanje skladbe; prednost ima
// izvirni album: album/single pred kompilacijo, najzgodnejša izdaja), nato iTunes.
// Ovitek se naloži v bucket song-images/themes/.
//
// Uporaba:
//   node --env-file=.env.local scripts/fill-song-themes.mjs [--id <song_id>] --preview out.html
//   node --env-file=.env.local scripts/fill-song-themes.mjs [--id <song_id>] --write [--from picks.json]
//
// --preview zapiše HTML z najdenimi ovitki (in picks.json zraven), nič ne spremeni.
// --write naloži in zapiše; z --from uporabi ročno pregledan picks.json
// (vnos z "url": null se preskoči).

import { readFileSync, writeFileSync } from "node:fs";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const apiKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !apiKey) {
  console.error("Manjkata NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (glej .env.local).");
  process.exit(1);
}
const LIBRARY_OWNER_ID = "a14ed5f4-8ae8-497e-a4fc-0ad6c82f38c9";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const idArg = opt("--id");
const previewPath = opt("--preview");
const fromPath = opt("--from");
const write = args.includes("--write");
if (!previewPath && !write) {
  console.error("Podaj --preview <out.html> ali --write.");
  process.exit(1);
}

const headers = { apikey: apiKey, Authorization: `Bearer ${apiKey}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// fetch, ki ob omrežni napaki (npr. ENOTFOUND) poskusi znova in nazadnje vrne null
async function safeFetch(url, init) {
  for (let i = 0; i < 3; i++) {
    try {
      return await fetch(url, init);
    } catch {
      await sleep(5_000 * (i + 1));
    }
  }
  return null;
}

const norm = (s) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/ - .*$/, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const COMPILATION_RE = /greatest|best of|\bhits\b|collection|anthology|essential|\bgold\b|platinum|\blive\b|v .?zivo|unplugged|now that|ultimate|definitive|the very|\bbox\b|forever|signature|the singles|zbirka|najbolj|kompilacija|od a do s/i;

async function songs() {
  let q = `${supabaseUrl}/rest/v1/songs?select=id,title,author,spotify_url&user_id=eq.${LIBRARY_OWNER_ID}&verified_player_at=not.is.null&review_pending=eq.false&song_theme=is.null&order=title`;
  if (idArg) q = `${supabaseUrl}/rest/v1/songs?select=id,title,author,spotify_url&id=eq.${idArg}`;
  const r = await fetch(q, { headers });
  if (!r.ok) throw new Error(`songs ${r.status} ${await r.text()}`);
  return r.json();
}

let spotifyToken = null;
async function spotify(path) {
  if (!process.env.SPOTIFY_CLIENT_ID) return null;
  if (!spotifyToken) {
    const r = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    spotifyToken = (await r.json()).access_token;
  }
  for (let i = 0; i < 3; i++) {
    const r = await safeFetch(`https://api.spotify.com/v1/${path}`, { headers: { Authorization: `Bearer ${spotifyToken}` } });
    if (!r) return null;
    if (r.status === 429) {
      await sleep((Number(r.headers.get("retry-after")) || 5) * 1000);
      continue;
    }
    return r.ok ? r.json() : null;
  }
  return null;
}

function rank(c) {
  // manj je bolje: kompilacija / live zadaj, nato najzgodnejša izdaja
  const comp = c.albumType === "compilation" || COMPILATION_RE.test(c.album) ? 1 : 0;
  return comp * 1e5 + Number((c.date ?? "9999").slice(0, 4));
}

const ALIASES = { ccr: "Creedence Clearwater Revival" };
const authorOf = (song) => ALIASES[norm(song.author)] ?? song.author;

async function fromSpotify(song) {
  song = { ...song, author: authorOf(song) };
  const t = norm(song.title);
  const a = norm(song.author);
  const res = await spotify(`search?type=track&limit=10&q=${encodeURIComponent(`track:${song.title} artist:${song.author}`)}`);
  let tracks = res?.tracks?.items ?? [];
  if (!tracks.length) {
    const r2 = await spotify(`search?type=track&limit=10&q=${encodeURIComponent(`${song.title} ${song.author}`)}`);
    tracks = r2?.tracks?.items ?? [];
  }
  const cands = tracks
    .filter((tr) => norm(tr.name) === t || norm(tr.name).startsWith(t + " ") || t.startsWith(norm(tr.name) + " "))
    .filter((tr) => tr.artists.some((ar) => { const n = norm(ar.name); return n === a || a.includes(n) || n.includes(a); }))
    .filter((tr) => tr.album?.images?.length)
    .map((tr) => ({
      source: "spotify",
      album: tr.album.name,
      albumType: tr.album.album_type,
      date: tr.album.release_date,
      url: tr.album.images[0].url,
      size: tr.album.images[0].width,
    }));
  cands.sort((x, y) => rank(x) - rank(y));
  return cands;
}

async function fromItunes(song) {
  song = { ...song, author: authorOf(song) };
  const t = norm(song.title);
  const a = norm(song.author);
  // iTunes po ~20 hitrih zahtevah vrača 403/429: počasi in s ponovitvami
  let r;
  for (let i = 0; i < 4; i++) {
    await sleep(i ? 20_000 * i : 3_000);
    r = await safeFetch(`https://itunes.apple.com/search?entity=song&limit=25&term=${encodeURIComponent(`${song.author} ${song.title}`)}`);
    if (r?.ok) break;
  }
  if (!r?.ok) return [];
  const { results = [] } = await r.json();
  const cands = results
    .filter((x) => norm(x.trackName) === t || norm(x.trackName).startsWith(t + " "))
    .filter((x) => { const n = norm(x.artistName); return n === a || a.includes(n) || n.includes(a); })
    .map((x) => ({
      source: "itunes",
      album: x.collectionName,
      albumType: x.collectionArtistName === "Various Artists" ? "compilation" : "album",
      date: x.releaseDate,
      url: x.artworkUrl100.replace("100x100bb", "1000x1000bb"),
      size: 1000,
    }));
  cands.sort((x, y) => rank(x) - rank(y));
  return cands;
}

const slug = (s) => norm(s).replace(/ /g, "-").slice(0, 40) || "song";

async function upload(song, url) {
  const img = await fetch(url);
  if (!img.ok) throw new Error(`prenos ${img.status}`);
  const bytes = Buffer.from(await img.arrayBuffer());
  const path = `themes/${slug(song.title)}-${slug(song.author).slice(0, 12)}-${Date.now()}.jpg`;
  const up = await fetch(`${supabaseUrl}/storage/v1/object/song-images/${path}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "image/jpeg", "x-upsert": "true" },
    body: bytes,
  });
  if (!up.ok) throw new Error(`upload ${up.status} ${await up.text()}`);
  const publicUrl = `${supabaseUrl}/storage/v1/object/public/song-images/${path}`;
  const patch = await fetch(`${supabaseUrl}/rest/v1/songs?id=eq.${song.id}`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ song_theme: { image: publicUrl } }),
  });
  if (!patch.ok) throw new Error(`patch ${patch.status} ${await patch.text()}`);
  return publicUrl;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function main() {
  const list = await songs();
  let picks;
  if (fromPath) {
    picks = JSON.parse(readFileSync(fromPath, "utf8"));
  } else {
    picks = [];
    for (const song of list) {
      let cands = await fromSpotify(song);
      // iTunes samo, ko Spotify nima izvirnega albuma (iTunes hitro začne zavračati)
      if (!cands.some((c) => rank(c) < 1e5)) cands = [...cands, ...(await fromItunes(song))];
      cands.sort((x, y) => rank(x) - rank(y));
      const best = cands[0] ?? null;
      picks.push({ id: song.id, title: song.title, author: song.author, ...(best ?? { url: null }), alternatives: cands.slice(1, 4) });
      console.log(`${best ? "✓" : "✗"} ${song.author} – ${song.title}${best ? `  [${best.source}] ${best.album} (${(best.date ?? "").slice(0, 4)})` : ""}`);
      await sleep(300);
    }
  }

  if (previewPath) {
    writeFileSync(previewPath.replace(/\.html?$/, "") + ".json", JSON.stringify(picks, null, 2));
    const cards = picks
      .map(
        (p) => `<div class="c${p.url ? "" : " miss"}">${p.url ? `<img src="${esc(p.url)}" loading="lazy">` : `<div class="none">ni najdeno</div>`}
<b>${esc(p.title)}</b><span>${esc(p.author)}</span><i>${esc(p.album ?? "")} ${esc((p.date ?? "").slice(0, 4))} · ${esc(p.source ?? "")}</i>
${(p.alternatives ?? []).map((a) => `<img class="alt" title="${esc(a.album)}" src="${esc(a.url)}" loading="lazy">`).join("")}</div>`,
      )
      .join("\n");
    writeFileSync(
      previewPath,
      `<!DOCTYPE html><meta charset="utf-8"><title>Ovitki</title><style>body{background:#111;color:#ddd;font:13px system-ui;margin:16px}
.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}.c{display:flex;flex-direction:column;gap:2px}
.c>img:first-child{width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px}.alt{width:40px;height:40px;object-fit:cover;display:inline-block;margin-right:4px;opacity:.7}
.none{aspect-ratio:1;display:grid;place-items:center;background:#300;border-radius:6px}span{color:#999}i{color:#777;font-size:11px}</style>
<h2>${picks.filter((p) => p.url).length}/${picks.length} najdenih</h2><div class="g">${cards}</div>`,
    );
    console.log(`\nPredogled: ${previewPath}`);
  }

  if (write) {
    for (const p of picks) {
      if (!p.url) continue;
      try {
        const u = await upload(p, p.url);
        console.log(`zapisano ${p.author} – ${p.title}: ${u}`);
      } catch (e) {
        console.error(`NAPAKA ${p.author} – ${p.title}: ${e.message}`);
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

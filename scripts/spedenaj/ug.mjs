// Verzije skladbe na Ultimate Guitar (korak 1c, .claude/skills/spedenaj/ug-official.md).
//   node --env-file=.env.local scripts/spedenaj/ug.mjs <songId>
// Izpiše Chords verzije po številu ocen, capo, tonaliteto in povezavo na uradno (Official) verzijo.
const [id] = process.argv.slice(2);
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!id || !url || !key) throw new Error("Uporaba: node --env-file=.env.local scripts/spedenaj/ug.mjs <songId>");
const [song] = await (await fetch(`${url}/rest/v1/songs?id=eq.${id}&select=title,author,chords_source_url`, { headers: { apikey: key, Authorization: `Bearer ${key}` } })).json();
if (!song?.chords_source_url?.includes("ultimate-guitar.com")) throw new Error("Skladba nima UG povezave.");
const res = await fetch(song.chords_source_url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", "Accept-Language": "en" } });
const m = (await res.text()).match(/class="js-store"\s+data-content="([^"]*)"/);
if (!m) throw new Error(`UG ${res.status}: js-store ni najden`);
const { tab, tab_view: v } = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")).store.page.data;
const show = (t) => `${t.type} v${t.version} | ${t.votes} ocen, ${Number(t.rating).toFixed(2)} | ${t.tonality_name || "-"} | ${t.tab_url}`;
console.log(`${song.author} — ${song.title}\ncapo: ${v.meta?.capo ?? "-"} | uglasitev: ${v.meta?.tuning?.value ?? "standardna/ni navedena"}`);
console.log(`v aplikaciji: ${show(tab)}`);
for (const t of (v.versions ?? []).filter((t) => /chords/i.test(t.type)).sort((a, b) => b.votes - a.votes)) console.log(`  druga: ${show(t)}`);
console.log(`uradna: ${v.official_tab_url || "NI"}`);

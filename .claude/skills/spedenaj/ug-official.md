# Uradna UG verzija kot vir akordov (korak 1c)

Namen: lažje in zanesljiveje dobiti akorde **instrumentalnih delov** (intro, interlude, solo, outro) pri znanih
skladbah z uradno (Official) verzijo na Ultimate Guitar. Uporabnikova odločitev 2026-12-26, prvič Fade to Black.

## 1. Ali je sploh potrebna? (najprej odloči)
Vir A = običajni tab z **največ ocenami** (ne najvišjo oceno). Uradne verzije **ne odpiraj**, če je skladba preprosta
in si z A zadovoljen:
- vsi instrumentalni deli so v tabu zapisani z akordi (ne samo s tablaturo) in nobeden ne manjka (`dump`:
  instrumentalni premori v LRC so pokriti);
- akordi teh delov so preprosti in se ujemajo s posnetkom (`a.json`; `dump --audio` brez slabih vrstic).

Potem v poročilu napiši "uradna verzija ni bila potrebna" in nadaljuj s korakom 2. Sicer pojdi po vrsti:
**najprej uradni Chords (2); šele če tam instrumentalni deli niso jasni ali se ne ujemajo z A, še PDF kitar (3).**

## 2. Uradni zavihek Chords (vir B)
- `node --env-file=.env.local scripts/spedenaj/ug.mjs <songId>` izpiše Chords verzije z ocenami, capo in povezavo na
  uradno verzijo (`NI` = postopek se konča).
- Odpri v uporabnikovem Bravu (Claude in Chrome; prijavljen je v UG) → preklop **Tab / Chords** → Chords.
- **Print** odpre nov zavihek `/tab/print?…` ("… @ Ultimate Guitar Archive"); okno Natisni se tam ne odpre samo:
  v tem zavihku poženi `setTimeout(() => window.print(), 300)` in shrani (4) kot `chords.pdf`.
- PDF zavihka Chords ni nujen: akorde po delih prebereš kar iz `<pre>` na strani (javascript_tool).
- B je pogosto poenostavljen (izpusti prehode, D5 pred E5 …) — zato ni samodejno boljši od A.

- Če se B in A razlikujeta samo na enem mestu, naj najprej razsodi zvok (kateri toni zvenijo: Alive ima v rifu G in B,
  torej `G6/A` iz taba in ne uradni `Asus4`). PDF je potreben šele, če zvok ne odloči ali deli v A manjkajo.

## 3. PDF kitar (vir C)
- Zavihek Tab → plošča Instruments: izberi kitaro, ki igra akorde — Rhythm Guitar ali Acoustic Guitar. Ena redko
  pokrije vse (Fade to Black: Acoustic = uvod in kitice, Rhythm 1 = od refrena naprej); prazni takti v PDF = vzemi
  še drugo. Lead in Bass nista potrebna.
- **Past: Print natisne prejšnjo kitaro, če stran še ni osvežena.** Po izbiri počakaj, da se notni zapis na posnetku
  zaslona res zamenja, šele nato Print. Po shranjevanju vedno preveri vsebino PDF-ja, preden mu daš ime.
- Strani v slike: `pymupdf` v spedenaj-venv, 130 dpi, branje po taktih. Prečke → toni; power akord = koren + kvinta.

## 4. Shranjevanje PDF-ja
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/spedenaj/save-print.ps1 -Title "<del naslova okna>" -Out "<polna pot>.pdf"`
pri odprtem oknu Natisni (cilj "Shrani kot PDF"). Med odprtim oknom zavihek ne odgovarja — to je normalno. Mapa:
`backups/ug-official/<izvajalec>-<naslov>/` (ni v gitu; repozitorij je javen, PDF-jev nikoli ne commitaj). Na koncu
zapri zavihke, ki si jih odprl.
**Okno Natisni se včasih ne odpre** in UG zavihek obstane (Alive: tudi ko je bil spredaj). Ne ponavljaj: zapri zavihek in
preberi zapis kar s strani (točka 6).

## 5. Primerjava in potrditev
1. Poravnaj capo in uglasitev; D5 proti D ni napaka, je pa zapis kot v uradni verziji (power akordi) zaželen.
2. Posnetek kot razsodnik: `<venv>/python scripts/spedenaj/align-official.py <videoId> takti.json --out casi.json` —
   uradne takte (akordi + BPM vsakega dela, tudi ko se tempo menja) poravna s posnetkom, izpiše čase taktov in oceni
   sporna mesta (`checks`). Razlika v oceni pod ~0,02 ne odloči; to povej.
3. Uporabniku pokaži **samo razlike** s priporočilom in viri; v bazo zapiši šele po potrditvi. Izjema od pravila
   "akordov iz UG ne spreminjaj" so samo potrjene razlike. Kar v seznamu ni bilo našteto, ostane po A.
4. Število ponovitev (solo, outro) preveri s poravnavo več dolžin; časi ostalih delov morajo ostati enaki.
5. `casi.json` uporabi za tape instrumentalnih delov (korak 5) — **prej preveri zamik mreže**: poravnava po akordih je
   lahko za osminko mimo (Fade to Black, akustični deli); izmeri ga po začetkih znanih tonov iz PDF-ja
   (brez PDF-ja: po menjavah basovskih tonov) za vsak del posebej in popravi samo dele, ki so zamaknjeni.
6. LRC časi vrstic lahko zamujajo 0,5–1 s ali na enem mestu zgrešijo celo kitico: primerjaj jih s takti in z `vocals.py`
   (korak 6b).

## 6. Tablature (samo na izrecno zahtevo)
Uporabnikovo pravilo 2026-12-26: note-po-note tablaturo intra ali sola dodaj **samo, ko jo za to skladbo izrecno naroči**
("dodaj instrumentalne tabe: intro, solo …") — dodaj samo dele, ki jih našteje; če jih ne, vprašaj katere.
- **Intro (rifi):** steza **Lead Guitar** (1, nato 2). **Solo:** steza **Solo Guitar**, sicer Lead Guitar. Ritem kitara ima
  tam pogosto pavze.
- **Beri kar s strani, PDF ni potreben** (tisk včasih obstane; Alive 2026-12-26): izberi stezo, skrij stransko ploščo
  steza (starš gumbov steza, ki nima `canvas`: `display='none'`) in sproži `resize` — šele takrat vrstice niso
  odrezane na desnem robu —, povečava 90 %, nato `scrollTo` po ~310 px in `zoom` na območje zapisa.
- Takte prepiši v `rows.json` in jih poravnaj z `node scripts/spedenaj/tab.mjs rows.json` (zapis je v glavi skripte).
- **Tab naj bo čim bolj popoln**: vse tehnike iz uradnega zapisa — `h` hammer-on, `p` pull-off, `/` `\` slide, `b` bend
  (`7b9` = cel ton, `7b8` = pol tona), `r` release, `~` vibrato, `x` mrtva struna, `(7)` vezan / tih ton, `PM` palm mute.
  Uporabljene znake pojasni z eno vrstico v opisu skladbe.
- Ponovljen rif zapiši enkrat, ne za vsako ponovitev.
- **Pripis ob struni `e` naj bo kratek** (`solo kitara (4. takt)`): vrstica je tablatura le, če je v njej dovolj črtic, sicer
  se pokaže med akordi (Fade to Black, 2026-12-26). `song.mjs write` na to opozori s "POZOR: vrstica N ni prepoznana
  kot tablatura" — opozorila ne pusti nerazrešenega.
- V besedilo gre **za vse** vrstice akordov dela `[Intro]` / `[Solo]`, s prazno vrstico vmes (sicer akordi postanejo njena
  glava in se tapi izgubijo); 4 takti na vrsto, pri gostem solu 2. V istem patchu podaj vse `chordSections` z novimi
  številkami vrstic in po zapisu primerjaj čase in tape s prejšnjimi.

 Privzeto je skrita, prikaže jo gumb "Tab" ob naslovu dela; praznih vrstic okrog nje ni treba šteti. Po zapisu
z `dump` preveri, da so časi in tapi na istih vrsticah. Če akordi nasprotujejo tablaturi, povej uporabniku.

## 7. Video v ozadju pri teh skladbah
"Official video" v zadetkih je lahko montaža oboževalca (Fade to Black) — poglej sličice `i.ytimg.com/vi/<id>/1–3.jpg` in
kanal; brez pravega spota vzemi koncert z uradnega kanala. Zamik izmeri s primerjavo zvoka v več oknih: koncert je lahko
uglašen pol tona nižje (zamakni kromagram za ±1), posnetek v živo pa hitrejši — takrat `cuts` na 30 s (Alive).

---
name: spedenaj
description: "Pripravi skladbo iz 'Pregled in odobritev' (songs.review_pending) za uporabnikov končni pregled v aplikaciji Bitne Tabs: zaklene en YouTube video, preveri popolnost besedila glede na LRCLIB, doda manjkajoči intro z akordi, oštevilči oznake delov (Verse 1, Chorus 2, Solo 1 …), natapka akorde introv in solov iz zvočne analize posnetka, preveri in popravi čase vrstic (brez prehitevanja) ter poroča, ali se akordi/tonaliteta taba ujemajo s posnetkom; doda še Nasvet, "Ali si vedel?" in temo skladbe (ovitek albuma). Sproži se, ko uporabnik reče 'spedenaj' (npr. 'spedenaj Break My Stride', 'spedenaj skladbe v pregledu'). Za zdaj samo ročno — ne kot del dodaj-iz-cakalne-vrste."
---

## Kontekst (ne raziskuj, samo uporabi)

- Kar uporabnik zdaj dela ročno, naredi ti; uporabnik na koncu naredi samo glavni pregled in obe potrditvi
  ("Akordi preverjeni", "Predvajalnik preverjen") — **teh oznak nikoli ne nastavi sam**.
- Delaš samo na skladbah z `review_pending = true`. **Skladbe z `verified_player_at` ne spreminjaj** (pravilo iz
  CLAUDE.md, `song.mjs write` jih zavrne).
- Orodji (vse branje/pisanje gre prek njiju, z istimi funkcijami kot aplikacija):
  - `node --env-file=.env.local scripts/spedenaj/song.mjs <ukaz>` — `list`, `videos <id>`, `editable <id> --out f`,
    `dump <id> [--text osnutek] [--audio a.json]`, `write <id> --patch p.json [--write]`. Opis ukazov in oblike
    `patch.json` je na vrhu datoteke. Brez `--write` samo pokaže, kaj bi zapisal; z `--write` pred zapisom shrani
    staro vrstico v `backups/spedenaj/` (vrnitev: PATCH teh polj nazaj).
  - `"$LOCALAPPDATA/Komadi/spedenaj-venv/Scripts/python" scripts/spedenaj/audio.py <videoId> --out a.json` — prenese
    zvok, vrne začetek glasbe, BPM, mrežo taktov (`downbeat` + k·`bar`) in za vsako polovico takta 3 najverjetnejše
    trozvoke + surovi kromagram. Zvok se prenese enkrat, hrani en dan
    (`%LOCALAPPDATA%\Komadi\spedenaj-zvok`) in ga uporabijo vse skripte. Okolje enkrat:
    `py -m venv "$LOCALAPPDATA/Komadi/spedenaj-venv"` in `…/Scripts/python -m pip install yt-dlp imageio-ffmpeg numpy`.
  - `"$LOCALAPPDATA/Komadi/spedenaj-venv/Scripts/python" scripts/spedenaj/beats.py <videoId> --from s --to s
    --downbeat d --beat b --chords Am,C,D` — ocena akordov taba za vsak udarec (za postavitev akordov nad zloge,
    korak 2.5).
    Če prenos vrne 403, posodobi yt-dlp (`pip install -U yt-dlp`) in poskusi znova.
  - `"$LOCALAPPDATA/Komadi/spedenaj-venv/Scripts/python" scripts/spedenaj/vocals.py <videoId> --lang sl
    --prompt besedilo.txt --out w.json` — Demucs izloči vokal, Whisper (faster-whisper, large-v3-turbo, CPU) ga
    prepiše v besede s časi (besedilo taba = namig). ~2–5 min na skladbo. Okolje enkrat:
    `…/Scripts/python -m pip install faster-whisper demucs soundfile`.
  - `node --env-file=.env.local scripts/spedenaj/autosync.mjs <id> --words w.json --out lines.json` — besede iz
    `w.json` poravna z vrsticami taba (samo naprej) → začetek/konec vsake zapete vrstice + delež ujetih besed;
    vrstice pod 40 % so ocenjene (enakomerno med sosednjima). `lines.json` gre v patch kot `"linesFrom"` (korak 6b).
- Začasne datoteke (osnutki, `a.json`, `patch.json`) piši v scratchpad seje, ne v repozitorij.
- Kako aplikacija uporablja podatke (podrobno v CLAUDE.md, "Pametni predvajalnik" in "Preverjene skladbe"):
  - `chords_text` = UG zapis; telo pesmi = vse od prve oznake/vrstice akordov naprej; indeksi vrstic v `dump`
    so indeksi telesa — na njih se vežejo vsi časi.
  - Brez `synced_lines` aplikacija čase vrstic računa sproti iz LRCLIB (`alignLyrics`, samo naprej, vsaka zapeta
    vrstica mora biti v tabu toliko krat, kot se poje). Z `synced_lines` veljajo shranjeni časi (kot "Posnemi čase").
  - `synced_chords` = deli z akordi (Intro, Solo 1 …): vsaka točka `{t, line, chord}`, `chord` = indeks `j` iz
    `dump` (pri vrsticah z besedilom je to indeks kosa, ne zaporedna številka akorda!). Veljajo samo na
    `synced_chords.videoId`.
  - `preferred_video_id` = video za vse naprave; vsi časi in zamiki so vezani nanj.
- **Pravila pisanja taba** (iz CLAUDE.md, uporabnikova odločitev): vsaka zapeta vrstica po vrsti, tolikokrat, kot
  se poje — brez "2x", "Refren", skrajšanih refrenov; besedilo kot na posnetku; instrumentalni deli kot vrstice
  samih akordov pod oznako (`[Intro]`, `[Solo 1]`); opombe samo v opisu (nad prvo oznako); zelo dolge vrstice
  razdeli (najdaljša vrstica določi velikost pisave v Sam Špili).

## Koraki (za vsako skladbo posebej)

### 0. Izbira
`song.mjs list` → pokaži skladbe v pregledu (preverjene so označene in jih preskoči). Če uporabnik ni povedal
katere, ga vprašaj (več jih lahko izbere). Za vsako skladbo `song.mjs dump <id>` za začetno stanje.

**Naslov in izvajalec**: če sta napisana narobe (tipkarska napaka, manjkajoča črka, neuradno črkovanje — npr.
"Eddie Rabbit" / "Driving my life away" namesto "Eddie Rabbitt" / "Drivin' My Life Away"), ju **kar popravi**
(uporabnikova odločitev) — tudi ko LRCLIB zato ne najde besedila (`dump`: "LRCLIB nima…"), preveri iskanje s
pravilnim imenom (`lrclib.net/api/search?track_name=…&artist_name=…`). Pred popravkom:
- poglej `author_images` za staro in novo ime: obstaja slika pod novim imenom → skladba se pridruži temu izvajalcu;
  obstaja samo pod starim → prepiši tudi vrstico v `author_images` (sicer kartica izgubi sliko);
- shrani `{id, title, author}` v `backups/spedenaj/<id>-title-author-<čas>.json`, nato PATCH `songs` (REST s
  service role ključem, kot `song.mjs`). Aplikacija ob spremenjenem naslovu/izvajalcu sama znova poišče LRC.
V poročilu navedi staro → novo ime.

### 1. Video (izberi in zakleni)
1. `song.mjs videos <id>` → kandidati z naslovom in kanalom.
2. Uporabnikova odločitev: **raje neuradni** posnetki (lyric/audio uploadi drugih kanalov — ne `…VEVO`, ne
   `- Topic`, ne uradni kanal izvajalca), ki **začnejo glasbo takoj**. Ne live, ne extended, ne intervjuji.
3. Za 1–3 najboljše po naslovu zaženi `audio.py` in vzemi tistega z:
   - `musicStart` < ~1,5 s,
   - dolžino blizu dolžine LRC kandidata (`dump` izpiše izbranega; ±3 s), sicer se čase LRC ne da uporabiti.
4. oEmbed "vgradnja OK" je samo namig — YouTube lahko vgradnjo zavrne šele v predvajalniku (napaka 150). Če
   uporabnik kasneje javi, da video ne igra, izberi naslednjega in ponovi korake 5–6.
5. Video gre v patch kot `"video"`, njegova analiza (`a.json`) se uporablja v vseh naslednjih korakih.
   Po zapisu videa posodobi še tempo za metronom: `node --env-file=.env.local scripts/fill-bpm.mjs --id <id>`
   (izmeri `songs.bpm` na zaklenjenem videu). Če `a.json` kaže polovični/dvojni tempo (npr. kitica s 4 akordi
   na takt), popravi `songs.bpm` ročno (PATCH) in to navedi v poročilu.
6. Če ima skladba že `synced_chords`/`synced_lines` za drug video, jih je treba za novi video narediti znova
   (ne samo prestaviti) — uporabnika na to opozori v poročilu.

### 1b. Skladba še nima časov → najprej jih naredi
Uporabnikova odločitev (2026-10-20): takoj po izbiri videa preveri, ali ima skladba čase vrstic — LRC s časi
(`dump`: "LRC: … povezanih X/Y") ali shranjene `synced_lines` za ta video. Če nima ne enega ne drugega (ali ima
`synced_lines` za drug video), **najprej naredi čase iz petja** (`vocals.py` → `autosync.mjs`, postopek v 6b) in jih
zapiši, šele nato nadaljuj s korakom 2. `w.json` (prepoznane besede) obdrži do konca: ko korak 4 spremeni besedilo,
`autosync.mjs` poženi znova z istim `w.json` (samo poravnava, brez ponovne prepoznave) in časi ponovno zapiši, da
ustrezajo končnemu besedilu.
**Skladba z LRC časi prepoznave petja ne potrebuje** (uporabnikova odločitev 2026-12-26, Heart of Gold: 7 od 13 minut,
brez spremembe časov): `vocals.py` tam ne poganjaj, tudi ne zaradi enega vzklika — čas določi po akordu in ga navedi
v poročilu kot ocenjenega.

### 1c. Uradna UG verzija (samo ko osnovni tab ne zadošča)
Uporabnikova odločitev 2026-12-26. Preprosta skladba, pri kateri si z najbolj ocenjenim tabom zadovoljen
(intro, interludiji, soli in outro so zapisani, lahki in se ujemajo s posnetkom) → **preskoči**. Sicer najprej
uradni zavihek Chords, nato po potrebi PDF Rhythm / Acoustic kitare, primerjava z osnovnim tabom in potrditev
razlik pri uporabniku. Postopek, pasti in orodja: `ug-official.md` v tej mapi. V poročilu navedi, ali je bila
uradna verzija uporabljena in kaj je popravila.
Tablature intra/sola iz uradne verzije dodaj **samo, ko jih uporabnik za skladbo izrecno naroči** (`ug-official.md`, točka 6).

### 2. Popolnost besedila
0. **Capo — vedno preberi celo UG stran** (uporabnikova odločitev 2026-12-06, Lemon Tree je izgubil capo 8):
   capo je lahko samo v `tab_view.meta.capo`, v opombi na koncu taba ali v opisu. Ko ima UG capo, mora
   `chords_text` imeti vrstico `Capo: N` (ali omembo, ki jo najde `findCapo`) — tudi ko opis prepišeš.
   Preveri: `meta.capo` iz `js-store` strani `chords_source_url` + iskanje "capo|kapo|fret" po celem tabu.
1. `song.mjs editable <id> --out osnutek.txt` → besedilo "akordi nad besedilom".
2. Iz `dump`: **LRC vrstice brez para** = zapete vrstice, ki jih tab nima (ali so napisane drugače). Za vsako:
   - refren/kitica, zapisana enkrat ali z "2x"/"Refren"/"(Chorus)": izpiši jo v celoti na mestu, kjer se poje,
     z akordi z mesta, kjer je prvič zapisana (stolpci akordov morajo ostati nad pravimi zlogi);
   - drugače zapisana vrstica: popravi besedilo, da se ujema s posnetkom (LRC je vodilo; tipkarske napake taba);
   - manjkajoča vrstica: dodaj jo z akordi, ki jih ima ta del drugje (enak del, ponovitev).
3. Odstrani "2x", "x2", "Repeat", "Refren" opombe iz telesa (ponovitve morajo biti izpisane).
4. **Brez LRC** (`dump` to pove): preveri samo očitne bližnjice (2x, "Refren", "(Chorus)") — jih izpiši, če je jasno,
   kaj ponavljajo, sicer javi v poročilu. Čase vrstic teh skladb naredi samodejno iz petja (korak 6b).
   **Popolnost preveri s petjem** (`w.json`, korak 1b), ker tab tega ne pove (Jaz sem izvisel, 2026-10-21: vsak
   refren se poje dvakrat, zapisan je bil enkrat — zadnja vrstica refrena je bila označena 13 s). Izpiši besede po
   frazah (preskok > 1,5 s = nova vrstica) in jih po vrsti primerjaj s tabom: vsak del, ki se poje večkrat, izpiši
   tolikokrat (v istem `[Chorus N]`, ločeno s prazno vrstico); drugačno besedilo ponovitve (»Sem spet izvisu«) prepiši
   po petju; vrstica v oklepaju, ki se poje, ostane brez oklepaja (sicer nima časa). `autosync.mjs` take primere
   javi kot "do naslednje vrstice X s za N besed" — tega opozorila nikoli ne pusti nerazrešenega.
5. **Akordi nad vsako vrstico z besedilom** (uporabnikova odločitev): vsaka zapeta vrstica v celem telesu mora
   imeti akorde nad besedami, kjer se zamenjajo — tudi ko tab akorde napiše samo enkrat (npr. samo nad prvo
   vrstico kitice in potem "repeat like verse", "Am / C / D", ali kitice brez akordov). **Postopek** (Six Blade
   Knife, 2026-10-19 — uporabnik ga je potrdil; uporabi ga vsakič, ko so akordi samo na začetku):
   1. **Zaporedje**: iz dela taba, kjer je zapisano (enaka kitica/refren → isto zaporedje), sicer iz `a.json`
      (imena akordov taba, ne surovi trozvoki). Riff/obrat (npr. Am C D = 2 takta) je enota.
   2. **Menjave po udarcih**: `scripts/spedenaj/beats.py <video> --from … --to … --downbeat <a.json> --beat
      <a.json> --chords Am,C,D,…` izpiše oceno akordov taba za vsak udarec (pol takta je pregrobo). Iz tega
      določi, na katerem udarcu obrata pride vsak akord (Six Blade Knife: Am na 1. udarcu, C na 5., D na 7.; po
      instrumentalnem delu se mreža lahko zamakne — preveri downbeat vsakega dela posebej).
   3. **Časi menjav** za vse obrate dela: začetek obrata `t0 + k·obrat` + odmik akorda.
   4. **Zlogi**: vsaka LRC vrstica (tudi del vrstice, ki ima svoj LRC čas — "Your six blade knife," 0:33,9 /
      "do anything for you" 0:36,2) poje zloge od svojega časa naprej po ~0,5 s/zlog (stisnjeno, če se sicer ne
      konča ~0,3 s pred naslednjo). Akord gre nad besedo z najbližjim začetkom zloga. Akord, ki pride do ~0,8 s
      pred vrstico in je na udarcu takta, gre na njen prvi zlog (predtakt: "Your [Am]six"); akord po koncu petja
      vrstice gre **na konec iste vrstice** (rep: "for you   C   D"), ne na začetek naslednje.
   5. **Zdrava pamet čez model**: linearni zlogi so le groba ocena (dolgi zadržani zlogi). Enaka melodija → enako
      mesto akorda v vseh kiticah ("Your six blade [C]knife" vsakič). Akord, ki pride malo pred LRC časom
      naslednjega dela vrstice, spada na zadnjo besedo pred njim (C pred "do" → nad "knife", ne nad "do" —
      uporabnik: "C zamujajo").
   6. **Cele obrate v vrstici**: fraza, ki se poje čez dva obrata, ima v vrstici oba (Am C D Am C D); obrat pred
      petjem iste fraze gre na začetek vrstice nad presledke ("Am C D  Anything you want it to"). Dolge vrstice
      deli na meji obrata. Takti brez petja med frazami ostanejo v vrsticah (kot rep ali začetek), cele
      instrumentalne dele pa v svoje vrstice samih akordov (in jih natapkaj, korak 5) — noben takt ne manjka.
   7. Na koncu v poročilu navedi, kje je postavitev negotova (uporabnik preveri ob poslušanju).
   V `dump` mora imeti vsaka vrstica z besedilom vrsto `pair` (akordi j:ime), nobena `text` z besedilom —
   izjema samo vrstice, kjer se res poje brez spremljave (navedi v poročilu). Primer: Six Blade Knife (tab je imel
   akorde le nad prvo vrstico kitice in "Am / C / D repeat like verse").
6. Po urejanju `song.mjs dump <id> --text osnutek.txt` → "LRC vrstice brez para" mora biti 0 (ali samo vrstice, ki
   so res samo spremljevalni vokal/vzklik — te navedi v poročilu).

### 3. Intro
1. Če telo že ima `[Intro]` (ali `Intro`/`Uvod`) z vrstico akordov → **pusti, kot je**.
2. Če ga ni: iz `a.json` vzemi polovice taktov od `musicStart` do začetka prve zapete vrstice (LRC čas + zamik) in
   določi akorde:
   - kromagram primerjaj z akordi taba (intro je skoraj vedno iz akordov prve kitice ali refrena — uporabi njihova
     imena, ne surovih trozvokov iz analize);
   - **zapiši vse takte** (uporabnikova odločitev): en akord na takt, noben takt ne sme manjkati — število akordov
     = (konec − začetek) / bar; preveri, da se izide (Drivin' My Life Away: Solo 1 je bil zapisan s 3 akordi, slišijo
     se 4). Kjer se akord menja sredi takta (ali se ponovi z drugo barvo, npr. E → E7), zapiši tudi to polovico
     (`C#m A E7 E7`); enak akord čez več taktov ponovi za vsak takt. Isto velja za vse instrumentalne dele (solo,
     interludij, outro); največ 4 akordi na vrstico;
   - **past: `bar` iz `audio.py` je pri hitrih skladbah dvojni takt** (Gospa natakarca, J. C. Van Damme,
     2026-10-25: `bar` ≈ 3,0 s pri ~80 BPM, uporabnik pa sliši takt 1,5 s — vsak zapisan akord je trajal dva
     takta). Če akord kitice/refrena v `a.json` tipično traja eno polovico takta, ali je skladba hitra (polka,
     rock'n'roll), vzemi za takt `bar/2`: en akord na vsako polovico, mreža `downbeat + k·bar/2`, in
     `songs.bpm` popravi na dvojni tempo;
   - vstavi `[Intro]` + vrstico akordov na začetek telesa (pred prvo oznako, za opisom).
3. **Taktnice v vseh instrumentalnih delih** (uporabnikova odločitev 2026-12-13, prvič Zadnja večerja — Lačni
   Franz): intro, solo, interludij, outro in vsaka druga vrstica samih akordov se piše s črtami, ena celica = en
   takt. **Črte `|` so vedno natanko ena nad drugo** (uporabnikova odločitev 2026-12-15, Pražen krompir):
   v vseh vrsticah istega dela je k-ta celica enako široka, širina stolpca = najširša celica v tem stolpcu
   (tudi celica z dvema akordoma) + presledek; ožje celice dopolni s presledki desno od akorda:
   ```
   | A#m   | D#m   | G#    | C#  F7 |
   | A#m   | D#m   | F7    | A#m    |
   ```
   **Izjema: takt z neenakomernim ritmom ali 3+ akordi** (uporabnikova odločitev 2026-12-27, Space Oddity, Africa):
   razmiki v taktu kažejo ritem (hitra akorda 1 presledek narazen, za dolgim akordom 3–4), taka vrstica pa ne širi
   polj drugih vrstic — te zapiši po svoji vsebini, neporavnano, sicer je akord v širokem polju videti daljši, kot je.
   Pregledovalnik deli širine samo med vrsticami, ki so v zapisu poravnane. Akordi enako dolgih taktov v isti vrstici:
   ```
   | C F   G   A A |                      | A    G#m C#m | C#m |
   | C F   G   A A |                      | B  D#m | G#m  B/F# | A/E  Bsus/F# | G#m |
   | Fmaj7 | Em    | A     |              | A    G#m C#m |
   | C     | D     | E     |
   ```
   Dva akorda, ki **skupaj trajata en takt** (po časih iz `a.json` ali natapkanih), gresta v isto celico, med
   njima 2 presledka; ta celica razširi samo svoj stolpec, ne drugih. Akorda, ki trajata
   vsak svoj takt, ostaneta v dveh celicah. Preden zapišeš, preveri v osnutku, da so `|` v vseh vrsticah dela
   na istih stolpcih.
   **Dolžina takta za vsak del posebej** (napaka 2026-12-15, Pražen krompir): ne vzemi ene dolžine za celo
   skladbo — intro, interludij in outro so lahko natapkani v drugem tempu (tam: intro ~2 s, interludij 1,37 s,
   outro ~1,8 s). Takt dela = tipično trajanje akorda v tem delu (mediana razlik med zaporednima točkama) —
   **a preveri ga z dolžino vrstice**: ima drug del isto zaporedje akordov (interludij = intro), mora biti
   vrstica enako dolga in razdeljena na enake takte. Pražen krompir: interludij je imel točke iz analize na
   mreži 1,37 s (mediana 1,37 → napačno "takt 1,37 s"), vrstica pa je trajala 8,2 s kot v introu = 4 takti po
   ~2 s. Točke na mreži, ki se ne ujema s takti, so napačno natapkane — v poročilu jih navedi. Dva
   zaporedna akorda, ki trajata vsak približno pol takta tega dela, gresta v isto celico (`| C  E7 |`). Takih
   mest ne puščaj za poročilo — popravi jih: združitev celice ne spremeni indeksov akordov (`chord`) in
   natapkanih časov (preveri z `dump`).
   **Preden daš dva akorda v isto celico, izmeri po četrtinah takta** (uporabnikova odločitev 2026-12-26, Heart of
   Gold): `beats.py … --beat <takt/4>` v vseh ponovitvah dela. Polovice iz `a.json` zavajajo, kadar naslednji akord
   pride malo pred taktom: D je držal 3/4 takta, zapisan pa je bil `| D  Em | Em |` namesto `| D | Em |`. Akord, ki
   drži večino takta, ima svojo celico; naslednji dobi svojo, natapkan pa je, ko zares zazveni.
   Akord čez več taktov se ponovi v vsaki celici
   (`| C      | C      |` — vsak takt je svoj akord, da se natapka). Ne `%` in ne prazne celice. Velja tudi za
   obstoječe instrumentalne dele iz UG/zabrenkaj taba: prepiši jih v to obliko po taktih iz `a.json` (ali iz
   uporabnikovih natapkanih časov, če že obstajajo). Vrstice samih akordov v zapetih delih (npr. "rep" za
   vrstico) ostanejo brez črt.
   **Kar se je uporabnik odločil pri taktnicah preverjenih skladb (2026-12-19/20, ~100 skladb):**
   - **Privzeto en akord na celico**, ko so akordi dela enakomerno dolgi — tudi če `bpm` kaže dva akorda na takt
     (`bpm` je pogosto pol ali dvojni tempo; 23, Svinja pijana, Drugače bom živel). V isto celico dva akorda le,
     kadar sta v delu očitno krajša od ostalih (F+E v `| F  E |`, Daleč je za naju pomlad; `| G  A7 |` ob daljših
     Hm/F#m, Ti si mi u krvi).
   - **Akord, ki traja dvakrat dlje** od ostalih v delu: ali ponovi akord v dveh celicah in drugega natapkaj na
     sredino (Vojna idej: `| Dm | G | G | C |`), ali raztegni celico čez dva stolpca vrstice nad njo (500 miles:
     `| G           |` pod `| Em   | G    |`). Katero — vprašaj.
   - **Brez podvojene vrstice akordov nad tablaturo** (Always On My Mind, 2026-12-27): ko delu s tablaturo dodaš vrstico s
     taktnicami, izbriši staro vrstico akordov tik nad strunami (glavo tablature), sicer se isti akordi pokažejo dvakrat.
   - **Tablature**: črte pokaže prva struna (`|` med akordi glave). Če takt tablature pokriva dva akorda, vstavi
     `|` na sredino takta v vseh 6 strunah (ne med dve cifri), ne pred stolpec akorda (glava se s tablaturo ne
     ujema natančno). Glavo z enim akordom na stolpcu 0 premakni za prvo `|` (stolpec 2), sicer se pokaže brez
     črte pred akordom. Rifa, ki je en takt ponovljen ×4 (Jolene), ne razbijaj.
   - Vrstico s 7–8 akordi enakih taktov lahko razdeliš na 2 × 4; dolgih vrstic s pravilnimi takti ne deli na silo.
   - **Ko nisi prepričan, kako postaviti črte** (neenakomerni tapi, kromatični prehodi po ~0,4 s, sinkope, 3/4,
     akordi nad besedilom "lajla"/"ooo"), **jih ne ugibaj**: del pusti brez črt in uporabnika **izrecno opozori**
     v poročilu (pod svojim naslovom "Taktnice — negotovo"): kateri del, časi akordov in 2 možna zapisa. Posebej
     pri Adiju Smolarju (uporabnik: "če nisi siguren, ne spreminjaj").

### 4. Oznake delov
1. Vsak del telesa mora imeti oznako v svoji vrstici: `[Intro]`, `[Verse 1]`, `[Verse 2]`, `[Pre-Chorus 1]`,
   `[Chorus 1]`, `[Chorus 2]`, `[Bridge]`, `[Solo 1]`, `[Solo 2]`, `[Interlude]`, `[Outro]`.
   - Številko dobijo deli, ki se ponovijo (Chorus 1, 2, 3); enkratni deli (Bridge, Outro, Intro) brez številke.
   - Kitica brez oznake → določi jo po vsebini (enaki akordi/besedilo kot drugje → isti tip dela).
2. **Instrumentalni deli, ki jih tab nima**: `dump` izpiše "Instrumentalni premori v LRC (≥ 6 s)". Za vsak premor
   (razen intra) preveri v `a.json`, ali se tam igra (rms ni tišina): če tab tam nima dela, dodaj `[Solo N]` (ali
   `[Interlude]`) z vrstico akordov iz kromagrama (spet z imeni akordov taba; pogosto je to progresija kitice).
   Ena vrstica = 4 takti (s taktnicami, korak 3.3); daljše razdeli.
   - Preveri tudi vrstico "Možni instrumentalni deli brez prazne LRC vrstice" — LRC pogosto nima prazne vrstice
     pred solom za refrenom (Drivin' My Life Away: 9 s za Chorusom 1 ni bilo med premori). V `a.json` preveri,
     ali se tam igra, in naredi del kot zgoraj.
   - **Akordi sola/interludija gredo vedno v svojo vrstico pod svojo oznako** (uporabnikova odločitev), nikoli na
     konec zapete vrstice: tab pogosto piše "`Lookin' for a sunny day.  C#m A E7`" — premakni `C#m A E7` v
     `[Solo N]` (če se tam nadaljuje še kaj, dodaj na isto vrstico, npr. `C#m A E7 E D`), zapeti vrstici pusti
     samo akorde nad njenimi zlogi in ji konec (`lineOverrides.end`) skrajšaj na začetek sola.
3. Zelo dolge vrstice (besedilo > ~45 znakov ali akordov > 8) razdeli na dve, akorde pa porazdeli nad pravimi zlogi.
4. Zapiši besedilo: patch `{"text": "osnutek.txt", "video": "…", "duration": <dolžina videa>}` → `write` brez
   `--write`, preglej povzetek, nato z `--write`. Takoj zatem `dump <id> --audio a.json` (indeksi vrstic so zdaj novi).

### 5. Tapkanje intra in solov (`synced_chords`)
**Past pri taktnicah**: vsaka `|` je svoj kos vrstice, zato je `chord` (`j`) akordov v vrstici s črtami 1, 3, 5 …
(ne 0, 1, 2). Indekse vedno vzemi iz `dump` po zapisu besedila. Ko črte dodaš vrstici, ki že ima natapkane
akorde, točke premapiraj: k-ti akord vrstice → k-ti `j` iz novega `dump` (sicer kažejo na črte in akordi se ne
obarvajo).
**Čas točen, oznaka 0,25 s prej** (uporabnikova odločitev 2026-12-26, za nove skladbe: "časi so točni, samo bi bilo dobro,
da se prikažejo malo prej"): `t` v patchu je trenutek, ko akord zazveni — ničesar ne odštevaj in ne prištevaj.
`song.mjs write` novemu delu sam nastavi `offset` −0,25 (viden pri delu v "Posnemi čase", −/+); obstoječi del obdrži
svojega. Že natapkanih skladb zaradi tega ne popravljaj.
1. **Najprej preveri mrežo taktov**: v `a.json` morajo akordi prve kitice (iz `dump`) padati na začetke taktov
   (`downbeat + k·bar`). Če se menjave dosledno zgodijo pol takta kasneje/prej, premakni mrežo za pol takta
   (`downbeat ± bar/2`). (Pri Break My Stride se intro in kitica začneta na udarcu takta, glasba od 0,72 s.)
2. Za vsak intro in solo naredi en del (`name` = oznaka iz taba: "Intro", "Solo 1", …):
   - vsak akord vrstice dobi čas začetka svojega takta — po vrsti, kot jih kromagram potrdi (za vsako polovico
     takta preveri, da ima akord iz taba visoko oceno; če taktov več kot akordov, je akord dolg več taktov);
   - več akordov v enem taktu (npr. `C C Dm C7/E`) → po udarcih (`bar/4`); to označi v poročilu kot negotovo;
   - `end` = začetek naslednje zapete vrstice (LRC čas + zamik) ali konec instrumentalnega dela — **vedno ga
     nastavi**: brez njega ostane zadnji akord označen še 4 s v kitico (z `end` daleč naprej pa celo do tja in
     Smart play obstane — Break my stride, 2026-12-20). En del = en strnjen instrumentalni odsek; dva odseka s
     petjem vmes nista isti del (Fast Car);
   - `line`/`chord` = indeksi iz zadnjega `dump` (`j` pri vsakem akordu).
3. Patch `{"chordSections": [ … ]}` → `write` (najprej brez `--write`).
4. **Po zapisu izmeri vsak del**: `dump <id> > dump.txt`, nato `python scripts/spedenaj/check-taps.py <videoId> dump.txt`.
   Če bas **in** harmonija brez "?" kažeta isti zamik nad ±0,15 s, popravi `t` tega dela (ne `offset`) in izmeri znova. Če
   se ne strinjata ali imata "?", časov ne spreminjaj: del navedi v poročilu, da ga uporabnik posluša.

### 6. Časi vrstic (skladbe z LRC; brez LRC → 6b)
Cilj: vrstica je označena natanko takrat, ko se poje — nič prehitevanja, nič označevanja čez instrumentalni del.
0. **Prava LRC različica**: aplikacija izbere različico po dolžini videa — `dump --audio` uporabi isto (dolžino iz
   `a.json`). `dump` izpiše "vse različice"; z `--album "…"` si oglej drugo. Primerjaj čase vrstic po delih z
   menjavami akordov v `a.json` (posebej po dolgih premorih: solo, bridge). Če se druga različica bolje ujema, patch
   `"lrcAlbum": "…", "saveLines": true` (in morebitni `lineOverrides`) → shranjeni časi iz te različice. Primer
   Dreamer: po dolžini videa izbrana "Down To Earth" je imela Verse 3 in zadnje refrene ~6,8 s prepozno, "Best Metal
   Ballads" se je ujemala povsod.
1. **Globalni zamik**: primerjaj LRC začetke delov (prva vrstica kitice/refrena) z menjavami akordov v `a.json`
   (prvi akord vrstice mora zazveneti ob njenem LRC času, oz. na najbližjem taktu, če se petje začne z
   dvigom/predtaktom). Če so vse vrstice dosledno zamaknjene za ≥ 0,25 s, patch `"lrcOffset": <sekunde>`
   (pozitivno = besedilo kasneje).
2. **Vrstice v napačnem delu**: za vsak del preveri, da LRC čas njegove prve vrstice pade tja, kjer kromagram kaže
   akorde tega dela (in ne npr. sredi sola). Tipična napaka LRCLIB: prva vrstica po solu ima čas iz sredine sola
   (Break My Stride: bridge 1:36 namesto 1:45,6 — ostale vrstice bridga so bile pravilne, razmik ~4,3 s). Pravi čas
   = začetek takta, kjer se začnejo akordi tega dela (preveri z razmikom do naslednjih vrstic).
3. **Konci**: vrstica pred instrumentalnim delom ne sme ostati označena čez njega — `end` naj bo konec petja
   (aplikacija sama omeji na 0,9 s/besedo, a če je LRC konec očitno predolg, ga v override skrajšaj).
4. Popravke zapiši kot `"lineOverrides": [{ "line", "t", "end" }]` → `write` naredi `synced_lines` iz LRC poravnave
   (ali obstoječih shranjenih časov) + popravkov, s ključi. Če popravkov ni, `synced_lines` NE zapisuj (aplikacija
   ostane na sprotnem LRCLIB).

### 6b. Časi vrstic brez LRC (samodejno iz petja — prototip)
Za skladbe, ki jih LRCLIB nima s časi (`dump`: "LRCLIB nima…"), namesto ročnega tapkanja (uporabnikova odločitev,
2026-10-20). Prvič se naredi že v koraku 1b; tu jih po končnem besedilu le še enkrat poravnaj in preveri:
1. Besedilo taba (samo zapete vrstice, `editable` brez vrstic akordov) shrani v `besedilo.txt` kot namig.
2. `vocals.py <video> --lang <sl|hr|sr|en …> --prompt besedilo.txt --out w.json` (jezik po skladbi; zaklenjeni video
   iz koraka 1).
3. `autosync.mjs <id> --words w.json --out lines.json` → preglej poročilo: vrstice z "?" (pod 70 %) in "?? ocena"
   primerjaj s kromagramom v `a.json` (začetek vrstice ≈ menjava akorda njenega prvega akorda) in jih po potrebi
   popravi v `lines.json`.
   **"100 %" pri ponovljenih vrsticah ni dokaz** (Premau, 2026-10-21: Chorus 1 in pol Chorusa 2 sta bila
   zamaknjena za eno vrstico, ~2 s prepozno, vse vrstice pa so kazale 100 %, ker so enake). Vsak opozorilni
   razdelek "⚠ preveri" na koncu poročila razreši, preden zapišeš — posebej "neporabljeno … ≈ vrstica N" (petje,
   ki ga poravnava ni dodelila nobeni vrstici → sosednje vrstice so zamaknjene), "samo X s za N besed" in
   "začne pred koncem prejšnje". V refrenih z enakimi vrsticami preveri še ritem: vrstice si sledijo v enakih
   razmikih (Premau ~2,05 s); vrstica, ki odstopa, je narobe. Popravi z `lineOverrides` po prepoznanih besedah
   (`w.json`: `start` prve besede vrstice) in razmiku.
4. Patch `{ "video": "…", "linesFrom": "lines.json" }` (+ morebitni `lineOverrides`) → `write` brez `--write`, nato
   z `--write`. Zapiše `synced_lines` s ključi, kot "Posnemi čase".
5. V poročilu navedi delež zanesljivih vrstic in ocenjene/negotove vrstice — te uporabnik preveri ob poslušanju.

### 7. Akordi glede na posnetek (samo poročilo)
`dump <id> --audio a.json` izpiše ujemanje: najboljši premik tonalitete (≠ 0 → tab je morda v drugi tonaliteti ali
s capom — preveri, ali opis taba omenja capo) in vrstice, kjer se akordi slabo ujemajo. Akordov kitic/refrenov
**ne spreminjaj** — samo navedi v poročilu (uporabnikova odločitev).

**Primerjava z zabrenkaj.si** (uporabnikova odločitev): če ima skladba `zabrenkaj_url` (ali je pesem na
zabrenkaj.si — poišči na `https://www.zabrenkaj.si/vse-pesmi/` in povezavo zapiši v `zabrenkaj_url`, samo
povezavo, nikoli vsebine), preveri tudi akorde od tam: po vrsticah primerjaj akorde taba z zabrenkaj in s
posnetkom (`a.json`) ter v poročilu navedi, kje se razlikujejo in kateri vir se bolje ujema s posnetkom.
Pozor: stran akorde pogosto naloži šele v brskalniku (v HTML jih ni — Z Goričkega v Piran); takrat poskusi z
brskalnikom (Claude in Chrome), sicer v poročilu napiši, da jih ni bilo mogoče prebrati. Akordov taba tudi
tu ne spreminjaj sam — samo poročaj.

### 8. Končna kontrola in poročilo
0. **Nasvet (ponavljajoča se zaporedja)**: ko je besedilo z oznakami delov zapisano, zaženi
   `song.mjs tips <id> --write` — poišče, ali se cela skladba vrti na enem zaporedju akordov ali imajo vse kitice /
   refreni … isto zaporedje (`src/lib/chordPatterns.ts`), in to shrani v `songs.chord_tips` (null, če ni ničesar);
   pregledovalnik to pokaže v okencu "Nasvet" desno od akordov skladbe. V poročilu navedi, kaj je našel.
   Po vsaki kasnejši spremembi besedila (akordi, oznake) ga zaženi znova.
0b. **"Ali si vedel?" (opis pesmi in 5 zanimivosti)** — uporabnikova odločitev 2026-10-20, za vsako skladbo.
   Napiši `story.json` = `{ "about": "…", "facts": ["…" ×5], "sources": ["url", …] }` v slovenščini in zapiši z
   `song.mjs story <id> --file story.json` (poskusno) → `--write` (`songs.song_story`; pregledovalnik ga pokaže v
   zelenem okencu "Ali si vedel?" desno od "Nasvet"). Dovoljeno tudi pri preverjenih skladbah (samo prikaz).
   - `about`: 2–3 kratki odstavki (ločeni s prazno vrstico): o čem pesem govori (povzetek besedila s svojimi
     besedami, ne citati), kdo jo je napisal, kdaj in zakaj (povod, ozadje), kakšen je njen namen / sporočilo.
   - `facts`: do 5 kratkih zanimivosti (1–2 stavka) — če ni toliko preverjenih, manj ali `[]` (takrat je zgodba v `about`; uporabnikova odločitev 2026-10-21, Daleč je za naju pomlad): nastanek, snemanje, uspeh na lestvicah, priredbe,
     filmi, nenavadni podatki. Brez ponavljanja tega, kar je že v `about`.
   - **Samo preverjena dejstva**: vsako dejstvo potrdi s spletnim iskanjem (WebSearch: Wikipedia, Songfacts,
     intervjuji); kar ni potrjeno, izpusti — raje manj znana, a resnična zanimivost kot izmišljena. Pazi na
     priredbe: pri skladbi, ki jo izvaja drug izvajalec kot avtor (Killing Me Softly — Fugees, Last Kiss — Pearl
     Jam), opiši izvirnik in to različico. Naslov/izvajalec v bazi sta lahko napisana neuradno ("CCR", "Abba").
   - V `sources` navedi 1–3 URL-je, iz katerih si črpal (ne prikazujejo se, služijo preverjanju).
0c. **Tema skladbe (ovitek albuma)** — uporabnikova odločitev 2026-12-15, za vsako skladbo, ki še nima
   `song_theme`. `songs.song_theme = { image }`: pregledovalnik in Sam Špili pokažeta ovitek skoraj prozorno na
   črnem ozadju (CLAUDE.md, "Tema skladbe"). Dovoljeno tudi pri preverjenih skladbah (samo prikaz).
   - `node --env-file=.env.local scripts/fill-song-themes.mjs --id <id> --preview <scratchpad>/ovitek.html` →
     izpiše izbrani album (vir, ime, leto) in zapiše `ovitek.json` z alternativami. Izbira daje prednost izvirnemu
     albumu pred kompilacijami in koncerti ter najstarejši izdaji.
   - Preveri izbiro: to mora biti album (ali singel), na katerem je skladba prvič izšla, **ne** remiks singel,
     bootleg, kompilacija ali karaoke (napake iz 2026-12-15: Tom Petty "Dockside", Happy Xmas "Imagine
     out-takes", Čolić "Najljepše ljubavne pjesme"). Pozor na priredbe in na drugo zasedbo z istim imenom
     skladbe: lahko je prav ona izvirnik (Zarjavele trobente je z albuma skupine Kongres). Če je izbira
     napačna, v `ovitek.json` nastavi `url`/`album` iz alternativ ali s Spotify iskanja albuma.
   - Zapiši: `fill-song-themes.mjs --id <id> --write --from <scratchpad>/ovitek.json` (sliko naloži v
     `song-images/themes/`).
   - Če pravega ovitka ni (domače skladbe, ki jih ni na Spotifyju ali iTunes), ga ne izmišljaj in ne vzemi
     približka: v poročilu napiši, da tema manjka, in uporabnika prosi za sliko (lahko tudi fotografijo izvajalca
     ali prizor iz filma, kot pri "Vsak po svoje").
0d. **Video v ozadju** — uporabnikova odločitev 2026-12-20, za vsako skladbo, ki še nima `backdrop_video`.
   `songs.backdrop_video = { videoId, offset }`: uradni video (sicer live, nikoli lyric/audio) se na računalniku
   predvaja prosojno levo od besedila (CLAUDE.md, "Video v ozadju"). Dovoljeno tudi pri preverjenih skladbah.
   - `node --env-file=.env.local scripts/fill-backdrop-videos.mjs --id <id> --preview <scratchpad>/ozadje.json`
     → izpiše izbrani video (naslov, kanal, `offset` = ocena iz razlike dolžin z zaklenjenim videom).
   - Preveri izbiro: video mora biti ta skladba tega izvajalca (ne druga skladba z istim imenom — Vsak po svoje),
     uradni spot ali koncert, ne lyric/audio/priredba. Preveri še, da se da vgraditi: starostno omejenih videov
     YouTube nikoli ne predvaja vdelanih (Garbage, oba uradna) — `curl` strani
     `https://www.youtube.com/embed/<id>` z refererjem in poišči `"status":"…"` (UNPLAYABLE / LOGIN_REQUIRED =
     neuporaben). Napačno izbiro popravi v `ozadje.json` (`pick.id` iz `alts` ali drugega iskanja).
   - Zapiši: `fill-backdrop-videos.mjs --write --from <scratchpad>/ozadje.json`.
   - Če uporabnega videa ni (večina skladb Adija Smolarja; starostna omejitev), ga ne izmišljaj: v poročilu napiši,
     da manjka. Uporabnik lahko da video datoteko (naloži jo v `song-images/backdrops/<id>.mp4` in nastavi
     `backdrop_video.src`) ali drug video (npr. koncert, kot `QQnIcj-pdr0` za Adijeve skladbe).
1. `song.mjs dump <id> --audio a.json` še enkrat: brez LRC vrstic brez para, vsaka vrstica z besedilom je `pair` (ima akorde), deli z akordi na pravem videu,
   shranjeni časi naraščajo, oznake delov oštevilčene.
2. Poročaj za vsako skladbo (kratko, slovensko):
   - izbran video (naslov, kanal, glasba od X s) in zakaj;
   - besedilo: dodane/popravljene vrstice, izpisani refreni, dodan intro, nove oznake;
   - natapkani deli (ime, čas od–do, število akordov) in negotova mesta;
   - popravljeni časi vrstic in zamik;
   - ujemanje akordov/tonalitete s posnetkom;
   - tema skladbe: kateri ovitek (album, leto) ali da manjka in potrebuješ sliko;
   - video v ozadju: kateri video (naslov, kanal, zamik) ali da manjka;
   - **taktnice**: v katerih delih so (en akord na celico / dva v celici) in posebej "Taktnice — negotovo": deli,
     kjer črt nisi postavil, ker nisi prepričan — s časi akordov in predlogoma, da se uporabnik odloči;
   - kaj ostane uporabniku: glavni pregled v aplikaciji (Pregled in odobritev → skladba → Sam Špili in navadni
     pogled ob predvajanju) ter "Akordi preverjeni" in "Predvajalnik preverjen".
3. Vse prejšnje stanje je v `backups/spedenaj/` — povej, da se da vrniti.

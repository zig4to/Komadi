import type { Era, Genre } from "@/lib/constants";

export interface Song {
  id: string;
  title: string;
  author: string;
  genre: Genre;
  era: Era;
  favorite: boolean;
  mood: string | null;
  origin: string | null;
  image_url: string | null;
  chords_url: string | null;
  chords_source_url: string | null;
  zabrenkaj_url: string | null;
  // Surov UG markup akordov ([ch]/[tab]) za vgrajen pregledovalnik
  // (ChordsViewer.tsx) — polni scripts/fill-chords-text.mjs, ne forma/uvoz.
  chords_text: string | null;
  // Akordi z druge strani (npr. pesmarica.rs), kadar jih ni na UG/zabrenkaj.si —
  // gumb v meniju "Akordi" dobi ime iz domene povezave (ChordsButtons.tsx).
  other_chords_url: string | null;
  // Kdaj je bila skladba označena kot priljubljena (null, če ni) — določa
  // mesec v "Priljubljeno ta mesec" / "Arhiv priljubljenih".
  favorited_at: string | null;
  // Kdaj sem skladbo označil kot "Znam" (osebno, tabela song_known, 0044) —
  // ni stolpec songs, Dashboard.tsx ga prekrije v allSongs.
  known_at?: string | null;
  youtube_url: string | null;
  // Točna povezava na Spotify skladbo / YouTube Music (albumska različica) —
  // polni ju skill dodaj-iz-cakalne-vrste; brez njiju ListenButton odpre iskanje.
  spotify_url: string | null;
  youtube_music_url: string | null;
  // Rezervni YouTube videi za mini predvajalnik v pregledovalniku akordov,
  // kadar youtube_url ne dovoli vgradnje (scripts/fill-youtube-embed-ids.mjs).
  youtube_embed_ids: string[] | null;
  // Zamik besedila s časi za "Smart play" (s, + = besedilo pozneje), za vsak
  // YouTube posnetek posebej ({ videoId: s }) — nastavi se v pregledovalniku
  // akordov (0028_add_lrc_offset.sql).
  lrc_offsets?: Record<string, number>;
  // Uvoz (batch) iz čakalne vrste, v katerem je bila skladba dodana — null
  // za ročno dodane in starejše skladbe. Glej ImportBatch spodaj.
  import_batch_id: string | null;
  copy_count: number;
  jam_added_at: string | null;
  jam_played: boolean;
  goal_added_at: string | null;
  goal_learned: boolean;
  created_at: string;
  // Lastnik skladbe (0029_add_user_accounts.sql) — vsak uporabnik ima svojo
  // knjižnico, skladbe drugih so vidne le v načinu "Skupno".
  user_id: string;
  // Skladba drugega uporabnika, iz katere je bila ta uvožena prek "Skupno".
  imported_from: string | null;
  // Dodal jo je skill dodaj-iz-cakalne-vrste in še čaka na stran "Pregled in
  // odobritev" — do odobritve je ni v knjižnici (0030_add_review_pending.sql).
  review_pending: boolean;
  // Ročno posneti časi vrstic za Smart play (0031_add_synced_lines.sql):
  // line = indeks vrstice v telesu pesmi (parseChords), t = sekunde v
  // posnetku videoId. Ima prednost pred LRCLIB.
  synced_lines?: SyncedLines | null;
  // YouTube posnetek, izbran v izbirniku mini predvajalnika — prvi kandidat
  // na vseh napravah (0032_add_preferred_video_id.sql).
  preferred_video_id?: string | null;
  // Ročno posneti časi posameznih akordov (0033_add_synced_chords.sql).
  synced_chords?: SyncedChords | null;
  // "Nasvet": ponavljajoča se zaporedja akordov (skill spedenaj, 0041_add_chord_tips.sql).
  chord_tips?: { whole: string[] | null; parts: { label: string; count: number; unit: string[]; which?: number[]; of?: number }[]; sameVerseChorus: boolean } | null;
  // Več verzij akordov (0046_add_chord_versions.sql): main = songs.chords_text,
  // ostale imajo svoj chords_text (npr. zabrenkaj.si). Izbira je na napravi.
  chord_versions?: { label: string; source?: string; chords_text?: string; main?: boolean; default?: boolean }[] | null;
  // Lahka za skill spedenaj — značka E na strani "Pregled in odobritev" (0047_add_easy.sql).
  easy?: boolean;
  // "Ali si vedel?": o čem govori pesem in 5 zanimivosti (skill spedenaj, 0042_add_song_story.sql).
  song_story?: { about: string; facts: string[]; sources?: string[] } | null;
  // Lastna tema skladbe: črna podlaga + skoraj prozorna slika v ozadju (0048_add_song_theme.sql).
  song_theme?: { image: string } | null;
  // Uradni video kot prosojno ozadje levo od besedila (0049_add_backdrop_video.sql).
  // layout: ročna postavitev okna (množitelja širine/višine, premik v vw/vh).
  // src: lastna video datoteka (song-images/backdrops/…), kadar YouTube videa ne pusti
  // vgraditi (npr. starostna omejitev); ima prednost pred videoId.
  // cuts: drugače zmontiran video — od časa pesmi at naprej velja offset tega reza.
  backdrop_video?: { videoId?: string; src?: string; offset?: number; cuts?: { at: number; offset: number }[]; layout?: { ws?: number; hs?: number; dx?: number; dy?: number } } | null;
  // Tempo za metronom (udarcev/min, scripts/fill-bpm.mjs iz zvoka, 0043_add_song_bpm.sql).
  bpm?: number | null;
  // Ročno preverjeno (0035_add_verification.sql): "Akordi v aplikaciji" so
  // pregledani; Smart play / Sam Špili je usklajen — ob tej potrditvi se časi
  // zamrznejo v synced_lines (frozen) in posnetek v preferred_video_id.
  verified_chords_at?: string | null;
  verified_player_at?: string | null;
}

// Posnet akord: t = čas v posnetku, line = vrstica v telesu pesmi, chord =
// zaporedni akord v tej vrstici.
// key = besedilo/oblika vrstice ob shranjevanju (lineKey) — po njem se čas
// prestavi, če se številke vrstic premaknejo (urejanje, drugačno razčlenjevanje).
export type ChordTap = { t: number; line: number; chord: number; key?: string };
// En instrumentalni del (Intro, Instrumental 1 …): lasten zamik (s) in
// konec ("Konec"; brez njega 4 s po zadnjem akordu).
export interface ChordSection {
  id: string;
  name: string;
  // Zamik dela (s) na računalniku; offsetPhone = na telefonu (zaslon < 1024 px),
  // če ni nastavljen, velja offset — isti posnetek se na telefonu lahko začne
  // za del sekunde drugače.
  offset: number;
  offsetPhone?: number;
  end: number | null;
  points: ChordTap[];
}
export interface SyncedChords {
  videoId: string;
  sections: ChordSection[];
  // Akordi v zapetih vrsticah so natapkani (skill podcrtaj-akorde): akord v
  // vrstici z besedilom je ob svojem času samo podčrtan, v vrstici brez
  // besedila (intro, solo, outro) pobarvan.
  sungUnderline?: boolean;
  // "Zamik akordov" (s): prišteje se delom, ki imajo akorde samo v zapetih
  // vrsticah (podčrtani akordi); intro/solo/outro ostanejo, kot so.
  sungOffset?: number;
}

// frozen = zamrznjeni izračunani časi (ob "Predvajalnik preverjen"), ne ročni
// tapi. end = konec vrstice (začetek naslednje vrstice LRC; brez njega začetek
// naslednje točke), key kot pri ChordTap.
export interface SyncedLines {
  videoId: string;
  frozen?: boolean;
  points: { t: number; line: number; end?: number; key?: string }[];
}

export type NewSong = Omit<
  Song,
  "id" | "created_at" | "copy_count" | "jam_added_at" | "jam_played" | "goal_added_at" | "goal_learned" | "youtube_url" | "spotify_url" | "youtube_music_url" | "import_batch_id" | "chords_text" | "youtube_embed_ids" | "lrc_offsets" | "user_id" | "imported_from" | "review_pending" | "synced_lines" | "preferred_video_id" | "synced_chords" | "verified_chords_at" | "verified_player_at" | "chord_tips" | "song_story" | "bpm" | "chord_versions" | "easy" | "song_theme" | "backdrop_video"
>;

export interface SimilarSong {
  title: string;
  author: string;
}

// Skladba dodana v Jam, ki je (še) ni v glavni knjižnici — glej gumb
// "Skladbe ni" in tabelo jam_extras v Dashboard.tsx.
// Ena skladba iz preteklega Jama (tabela jam_history) — song_id je null za
// "Skladbe ni" vnose in za skladbe, ki so bile medtem izbrisane iz knjižnice.
export interface JamHistoryEntry {
  id: string;
  song_id: string | null;
  title: string;
  author: string;
  added_at: string;
}

export interface Playlist {
  id: string;
  name: string;
  created_at: string;
}

export interface PlaylistSong {
  id: string;
  playlist_id: string;
  song_id: string;
  added_at: string;
}

// Vrstica Skupnega Jama (tabela shared_jam_items, 0034_add_shared_jam.sql) —
// ena vrsta za vse uporabnike. song_id: skladba iz knjižnice kateregakoli
// uporabnika, null = "Skladbe ni".
export interface SharedJamItem {
  id: string;
  song_id: string | null;
  title: string;
  author: string;
  added_by: string;
  added_by_name: string | null;
  added_at: string;
  played: boolean;
}

export interface JamExtra {
  id: string;
  title: string;
  author: string;
  added_at: string;
  played: boolean;
}

// Hitro predlagana skladba (naslov + avtor, brez ostalih podatkov) — glej
// gumb "Hitro" ob dodajanju nove skladbe in tabelo queued_songs. Prikazano
// in upravljano v SettingsMenu.tsx ("Čakalna vrsta").
export interface QueuedSong {
  id: string;
  title: string;
  author: string;
  added_at: string;
}

// En zagon skilla dodaj-iz-cakalne-vrste (tabela import_batches) s
// strukturiranim poročilom. Skill ob koncu zapiše `report` v tej obliki;
// vsa polja so neobvezna, da se starejša/nepopolna poročila ne sesujejo.
export interface ImportReportAdded {
  song_id?: string;
  title: string;
  author: string;
  genre?: string;
  era?: string;
  origin?: string;
  mood?: string;
  // Kratka utemeljitev razpoloženja (tema besedila).
  mood_reason?: string;
  // Katere povezave so bile najdene ob uvozu.
  links?: {
    ug?: boolean;
    pdf?: boolean;
    zabrenkaj?: boolean;
    other?: boolean;
    youtube?: boolean;
    youtube_music?: boolean;
    spotify?: boolean;
  };
  // Posebnosti te skladbe (npr. ne-originalna različica, ročna izbira).
  note?: string;
}

export interface ImportReport {
  added?: ImportReportAdded[];
  skipped?: { title: string; author: string; reason: string }[];
  remaining?: { title: string; author: string }[];
  author_images?: string[];
  notes?: string[];
}

export interface ImportBatch {
  id: string;
  created_at: string;
  report: ImportReport;
}

// Prijava napake na skladbi (gumb "Prijavi napako" v meniju kartice) —
// glej tabelo song_reports. Prikazano in upravljano v SettingsMenu.tsx
// ("Popravi skladbe").
export interface SongReport {
  id: string;
  song_id: string;
  title: string;
  author: string;
  note: string | null;
  reported_at: string;
}

// Skladba dodana na seznam "Mojih 20 skladb" (cilj učenja), ki je (še) ni v
// glavni knjižnici — enak vzorec kot JamExtra, glej tabelo goal_extras.
export interface GoalExtra {
  id: string;
  title: string;
  author: string;
  added_at: string;
  learned: boolean;
}

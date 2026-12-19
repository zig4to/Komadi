"use client";

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { matchesSearch, searchWords } from "@/lib/search";
import { flushSync } from "react-dom";
import type { User } from "@supabase/supabase-js";
import ChordsButtons from "@/components/ChordsButtons";
import JamBoard, { type JamBoardItem } from "@/components/JamBoard";
import JamSettingsMenu from "@/components/JamSettingsMenu";
import { GUEST_SHARE_TEXT, createGuestLink } from "@/lib/guestLink";
import ShareSheet from "@/components/ShareSheet";
import { fullNameFor, initialsOf } from "@/lib/userName";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { dedupeShared, importSharedSongs, songMatchKey } from "@/lib/importShared";
import Filters from "@/components/Filters";
import FeaturedArtists from "@/components/FeaturedArtists";
import HomeHighlights, {
  ACCENTS,
  formatEraLabel,
  HighlightRow,
} from "@/components/HomeHighlights";
import SettingsMenu from "@/components/SettingsMenu";
import SortMenu, { SONG_SORTS } from "@/components/SortMenu";
import SongCard from "@/components/SongCard";
import SongForm from "@/components/SongForm";
import ChordsViewer from "@/components/ChordsViewer";
import JamArchive from "@/components/JamArchive";
import Playlists from "@/components/Playlists";
import VoiceQuickAdd from "@/components/VoiceQuickAdd";
import AddChoiceIcons from "@/components/AddChoiceIcons";
import ChordsTextEditor from "@/components/ChordsTextEditor";
import { ImportHistory, ImportReports } from "@/components/ImportTabs";
import { FavoritesArchive, FavoritesThisMonth, VerifiedSongs, favoriteArchiveMonths } from "@/components/FavoritesMonth";
import { HomeAside, HomeBento, HomeGreeting } from "@/components/HomeDashboard";
import MainNav, { type MainNavTab } from "@/components/MainNav";
import Tuner from "@/components/Tuner";
import Scales from "@/components/Scales";
import Beginners from "@/components/Beginners";
import SongWriter from "@/components/SongWriter";
import { authorAccentHex } from "@/lib/authorColor";
import { DEFAULT_MOODS, DEFAULT_ORIGINS, ERAS, GENRES, LIBRARY_OWNER_ID } from "@/lib/constants";
import { pickDailyFeatured } from "@/lib/dailyRandom";
import {
  emptyFilters,
  hasActiveFilters,
  type FilterState,
} from "@/lib/filters";
import { isSupabaseConfigured, supabase } from "@/lib/supabaseClient";
import { useBackableOpen } from "@/lib/useBackableOpen";
import { usePersistentBool } from "@/lib/usePersistentBool";
import { usePersistentString } from "@/lib/usePersistentString";
import type { LineFocus } from "@/lib/syncedLyrics";
import { closeChordsViewer, openChordsViewer, useOpenChordsMode, useOpenChordsNav, useOpenChordsSongId } from "@/lib/openChords";
import {
  SHARED_VIEW_HEARTBEAT_MS,
  SHARED_VIEW_STALE_MS,
  publishRemoteView,
  type LocalView,
  type SharedViewMessage,
} from "@/lib/sharedChordsView";
import type { SharedViewProp } from "@/components/ChordsViewer";
import type {
  GoalExtra,
  JamExtra,
  SimilarSong,
  Song,
  SongReport,
  QueuedSong,
  ImportBatch,
  JamHistoryEntry,
  SharedJamItem,
} from "@/types/song";

// Skupna knjižnica (0038): vrstice LIBRARY_OWNER_ID (admin) so knjižnica vseh.
const VERIFIED_CANON_USER_ID = LIBRARY_OWNER_ID;

const QUEUE_TABS = ["queue", "reports", "history"] as const;
const SONGS_VISIBLE_VALUES = ["unset", "1", "0"] as const;
// Največ toliko zadetkov iskanja/filtrov naenkrat (glej visibleResults).
const RESULTS_PAGE = 40;
const QUEUE_TAB_LABELS: Record<(typeof QUEUE_TABS)[number], string> = {
  queue: "Čakalna vrsta",
  reports: "Poročila",
  history: "Zgodovina dodajanja",
};

interface RecentGroup {
  label: string;
  songs: Song[];
}

// Za zavihek "Novo": razdeli skladbe po dani lastnosti (avtor/obdobje/
// razpoloženje), obdrži samo skupine z vsaj eno skladbo, jih razvrsti po
// datumu najbolj nedavno dodane skladbe v skupini (najnovejše najprej) in
// za vsako obdrži le njenih `songsPerGroup` najnovejših skladb.
function groupByRecent(
  songs: Song[],
  keyOf: (song: Song) => string | null,
  maxGroups: number,
  songsPerGroup: number,
): RecentGroup[] {
  const byKey = new Map<string, Song[]>();
  for (const song of songs) {
    const key = keyOf(song);
    if (!key) continue;
    const list = byKey.get(key);
    if (list) list.push(song);
    else byKey.set(key, [song]);
  }

  return Array.from(byKey.entries())
    .map(([label, list]) => {
      const sorted = [...list].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      return {
        label,
        latest: new Date(sorted[0].created_at).getTime(),
        songs: sorted.slice(0, songsPerGroup),
      };
    })
    .sort((a, b) => b.latest - a.latest)
    .slice(0, maxGroups)
    .map(({ label, songs }) => ({ label, songs }));
}

// Gumbi pod kartico na strani Pregled in odobritev: vsi enako visoki, v mreži 2 × n.
const REVIEW_BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium leading-none transition disabled:opacity-50";

export default function Dashboard({ user }: { user: User }) {
  // allSongs = vse moje vrstice + tuje skladbe skupne "Delavnice" (v pregledu ali
  // s prijavo napake, 0037_shared_workshop.sql — vsi vidijo in urejajo isto kot
  // admin); `songs` (knjižnica, vsi ostali pogledi) samo moje, brez tistih, ki
  // še čakajo na "Pregled in odobritev". setSongs vedno dela na allSongs.
  const [rawSongs, setSongs] = useState<Song[]>([]);
  // Osebne priljubljene (song_favorites, 0038): song_id → favorited_at. Stolpca
  // songs.favorite/favorited_at se ne uporabljata več — favorite in favorited_at
  // v allSongs sta prekrita s temi (vsak vidi svoje).
  const [myFavorites, setMyFavorites] = useState<Map<string, string>>(new Map());
  // Moj privat Jam (private_jam, 0039): song_id → { added_at, played }; prekrije
  // songs.jam_added_at / jam_played (stolpca na skupni vrstici se ne uporabljata več).
  const [myJam, setMyJam] = useState<Map<string, { added_at: string; played: boolean }>>(new Map());
  // "Znam" (song_known, 0044): song_id → known_at, prekrito kot song.known_at.
  const [myKnown, setMyKnown] = useState<Map<string, string>>(new Map());
  const allSongs = useMemo(
    () =>
      rawSongs.map((s) => {
        const at = myFavorites.get(s.id) ?? null;
        const j = myJam.get(s.id);
        const jamAt = j?.added_at ?? null;
        const jamPlayed = j?.played ?? false;
        const knownAt = myKnown.get(s.id) ?? null;
        return s.favorite === !!at &&
          s.favorited_at === at &&
          s.jam_added_at === jamAt &&
          s.jam_played === jamPlayed &&
          (s.known_at ?? null) === knownAt
          ? s
          : { ...s, favorite: !!at, favorited_at: at, jam_added_at: jamAt, jam_played: jamPlayed, known_at: knownAt };
      }),
    [rawSongs, myFavorites, myJam, myKnown],
  );
  const songs = useMemo(() => allSongs.filter((s) => !s.review_pending && s.user_id === LIBRARY_OWNER_ID), [allSongs]);
  // Stran "Znam": zadnje označene najprej.
  const knownSongs = useMemo(
    () => songs.filter((s) => s.known_at).sort((a, b) => (b.known_at ?? "").localeCompare(a.known_at ?? "")),
    [songs],
  );
  const reviewSongs = useMemo(
    () =>
      allSongs
        .filter((s) => s.review_pending)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [allSongs],
  );
  const [reviewOpen, setReviewOpen] = usePersistentBool("komadi:review:open", false);
  // Skladbe, ki se ravno odobrijo ali vrnejo v knjižnico (id → kaj).
  const [approvingIds, setApprovingIds] = useState<Map<string, "approve" | "return">>(new Map());
  // Pregled in odobritev: kartice z razprtimi nastavitvami pod kartico (privzeto pospravljene).
  const [reviewExpanded, setReviewExpanded] = useState<Set<string>>(new Set());
  const toggleReviewExpanded = (id: string) =>
    setReviewExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [reviewError, setReviewError] = useState<string | null>(null);
  // "Skupno": skladbe drugih uporabnikov (select na songs je odprt za vse
  // prijavljene, glej 0029_add_user_accounts.sql), naložene ob prvem vklopu.
  // Iz njih si uporabnik skladbe uvozi v svojo knjižnico.
  const [sharedOn, setSharedOn] = usePersistentBool("komadi:shared:open", false);
  const [sharedSongs, setSharedSongs] = useState<Song[] | null>(null);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [authorImages, setAuthorImages] = useState<Record<string, string>>({});
  // Prijave napak (tabela song_reports, gumb "Prijavi napako" v SongCard.tsx).
  // Skladbe z odprto prijavo so skrite iz seznama "Vsi Komadi" in prikazane
  // na strani "Popravi skladbe" (fixOpen), dokler prijava ni označena kot
  // popravljena (tam ali v hitrem pregledu v SettingsMenu.tsx).
  const [reports, setReports] = useState<SongReport[]>([]);
  const [reportsError, setReportsError] = useState<string | null>(null);
  // Urejanje opisa posamezne prijave na strani "Popravi skladbe".
  const [noteEditId, setNoteEditId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  // Skladba, pri kateri čaka potrditev "Je bila skladba res popravljena?".
  const [confirmResolveId, setConfirmResolveId] = useState<string | null>(null);
  // Napredni urejevalnik besedila z akordi ("Uredi besedilo" na strani Popravi skladbe).
  const [chordsEditSong, setChordsEditSong] = useState<Song | null>(null);
  // Urejevalnik odprt iz pregledovalnika akordov (gumb "Urejevalnik"): ob
  // zaprtju se pregledovalnik spet odpre, z novim besedilom.
  const [editorFromViewer, setEditorFromViewer] = useState(false);
  // Vrstica, ki jo je Smart play označeval ob odprtju urejevalnika iz pregledovalnika.
  const [editorFocus, setEditorFocus] = useState<LineFocus | null>(null);
  // "Čakalna vrsta" (tabela queued_songs, gumb "Hitro" ob "Dodaj skladbo"):
  // hiter pregled v SettingsMenu.tsx + celostranski pogled (queueOpen).
  const [queuedSongs, setQueuedSongs] = useState<QueuedSong[]>([]);
  const [queuedError, setQueuedError] = useState<string | null>(null);
  // Vnos v čakalni vrsti, za katerega je odprt obrazec "Dodaj v knjižnico" —
  // po uspešnem shranjevanju se ta vnos odstrani iz čakalne vrste.
  const [queueAddingId, setQueueAddingId] = useState<string | null>(null);
  const [confirmRemoveQueuedId, setConfirmRemoveQueuedId] = useState<string | null>(null);
  // Zavihki strani "Čakalna vrsta": seznam, poročila uvozov in zgodovina
  // dodajanja (uvozi = tabela import_batches, glej ImportTabs.tsx).
  const [queueTab, setQueueTab] = usePersistentString("komadi:queue:tab", "queue", QUEUE_TABS);
  const [importBatches, setImportBatches] = useState<ImportBatch[]>([]);
  const [importBatchesError, setImportBatchesError] = useState<string | null>(null);
  const reportedSongIds = useMemo(
    () => new Set(reports.map((r) => r.song_id)),
    [reports],
  );
  // Prijave, združene po skladbi (vrstni red: najstarejša prijava prva).
  const fixItems = useMemo(() => {
    const bySong = new Map<string, SongReport[]>();
    for (const r of reports)
      bySong.set(r.song_id, [...(bySong.get(r.song_id) ?? []), r]);
    return [...bySong].flatMap(([songId, songReports]) => {
      const song = allSongs.find((s) => s.id === songId);
      return song ? [{ song, songReports }] : [];
    });
  }, [reports, allSongs]);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Song | null>(null);
  // Klik na glavni "+" najprej vpraša hitro/prek telefona (addChoiceOpen);
  // "Hitro" odpre samo naslov+avtor in zapiše v queued_songs (glej
  // SettingsMenu.tsx "Čakalna vrsta" za prikaz/upravljanje), "Prek telefona"
  // odpre obstoječi celoten SongForm (showForm, brez sprememb).
  const [addChoiceOpen, setAddChoiceOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  // "Glasovno": naslov in izvajalca narekuješ, nato se odpre obrazec "Hitro".
  const [voiceAddOpen, setVoiceAddOpen] = useState(false);
  const [quickAddTitle, setQuickAddTitle] = useState("");
  const [quickAddAuthor, setQuickAddAuthor] = useState("");
  const [quickAddError, setQuickAddError] = useState<string | null>(null);
  const [quickAddBusy, setQuickAddBusy] = useState(false);
  const [filters, setFilters] = useState<FilterState>(emptyFilters);
  const [defaultSongsVisible, setDefaultSongsVisible] = useState(true);
  // Na namizju (lg) je seznam vseh skladb privzeto skrit — na mobilnem
  // ostane viden (podatek o širini zaslona ni na voljo pred hidracijo, zato
  // to preveri šele po prvem izrisu).
  useEffect(() => {
    if (window.matchMedia("(min-width: 1024px)").matches)
      setDefaultSongsVisible(false);
  }, []);
  // Izbira "Prikaži"/"Skrij komade" se zapomni (localStorage) in preživi
  // osvežitev; dokler je uporabnik ne spremeni, velja privzeto zgoraj.
  const [storedSongsVisible, setStoredSongsVisible] = usePersistentString(
    "komadi:songs:visible",
    "unset",
    SONGS_VISIBLE_VALUES,
  );
  const songsVisible =
    storedSongsVisible === "unset" ? defaultSongsVisible : storedSongsVisible === "1";
  const [randomPick, setRandomPick] = useState<Song | null>(null);
  const [activeView, setActiveView] = useState<"list" | "newest" | "popular">(
    "list",
  );
  // Obstojno stanje (localStorage), da osvežitev strani med jam sessionom ne
  // vrže nazaj na domačo stran — glej usePersistentBool.
  const [jamOpen, setJamOpen] = usePersistentBool("komadi:jam:open", false);
  // Telefon: med iskanjem (fokus ali vpisano besedilo) se iskalno polje
  // razširi čez prosti prostor, gumba Jam/Playliste pa skrčita v ikoni.
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Naslovna vrstica seznama "Vsi Komadi" — cilj gumba "Vrni se na vrh".
  const listHeadingRef = useRef<HTMLDivElement>(null);
  const searchWide = searchFocused || filters.search !== "";
  // Telefon: iskalna vrstica pod glavo je skrita, odpre jo ikona v glavni
  // navigaciji (desno od Jama); vidna ostane, dokler je kaj vpisano.
  const [searchOpen, setSearchOpen] = useState(false);
  // "Akordi v aplikaciji": odprta skladba je v localStorage (src/lib/openChords.ts),
  // da po osvežitvi ostane odprta; pregledovalnik se izriše samo tu.
  const openChordsId = useOpenChordsSongId();
  // "samspili" = pregledovalnik se odpre v pogledu "Sam Špili" (3 vrstice).
  const openChordsMode = useOpenChordsMode();
  const openChordsNav = useOpenChordsNav();
  // Seznam skladb se riše po RESULTS_PAGE kartic, naslednje ob pomiku do dna
  // (LoadMoreSentinel). Brez tega je vsaka od prvih črk v iskanju (ujema se
  // skoraj vseh ~290 skladb) in brisanje zadnje črke (spet cel seznam)
  // izrisalo vse kartice in tipkanje/brisanje je zaostajalo. Ob vsaki
  // spremembi filtrov spet od začetka; "← Nazaj" (handleBackFromFilter) pa
  // nariše cel seznam, da se lahko vrne na prejšnji položaj.
  const [resultsPage, setResultsPage] = useState({ key: "", count: RESULTS_PAGE });
  const filtersKey = JSON.stringify(filters);
  const visibleResults = resultsPage.key === filtersKey ? resultsPage.count : RESULTS_PAGE;
  // Arhiv Jama (tabela jam_history): gumb "Arhiv" na sredini glave, ko je
  // Jam odprt; pod črto nato namesto trenutnega Jama pokaže pretekle.
  const [jamArchiveOpen, setJamArchiveOpen] = useState(false);
  const [jamHistory, setJamHistory] = useState<JamHistoryEntry[]>([]);
  const [jamHistoryError, setJamHistoryError] = useState<string | null>(null);
  const [jamExtras, setJamExtras] = useState<JamExtra[]>([]);
  // "Skupni Jam" (tabela shared_jam_items): ena vrsta za vse uporabnike, zavihek
  // levo od "Arhiv". sharedJamSongs = skladbe drugih uporabnikov, na katere kaže.
  const [jamShared, setJamShared] = usePersistentBool("komadi:jam:shared", false);
  // "Preuredi seznam" (nastavitve Jama): puščici ↑ ↓ v seznamu trenutnega Jama.
  const [jamReorder, setJamReorder] = useState(false);
  const [sharedJamItems, setSharedJamItems] = useState<SharedJamItem[]>([]);
  const [sharedJamSongs, setSharedJamSongs] = useState<Record<string, Song>>({});
  // "Preverjeno špila" (domača stran) je za vse enak: preverjene, odobrene
  // skladbe vseh uporabnikov (select na songs je odprt vsem prijavljenim),
  // naložene ob odprtju; lastne pridejo iz songs (sproti), tuje brez podvojitev.
  const [verifiedAll, setVerifiedAll] = useState<Song[]>([]);
  useEffect(() => {
    let cancelled = false;
    supabase
      .from("songs")
      .select("*")
      .not("verified_player_at", "is", null)
      .eq("review_pending", false)
      .then(({ data }) => {
        if (!cancelled && data) setVerifiedAll(data as Song[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // "Priljubljeno <mesec>" → "Drugi": priljubljene (odobrene) skladbe drugih
  // uporabnikov + njihova imena (RPC song_owner_names, 0036), naložene ob odprtju.
  const [othersFavorites, setOthersFavorites] = useState<Song[]>([]);
  const [ownerNames, setOwnerNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    // Priljubljene drugih (song_favorites): skladba iz skupne knjižnice, user_id =
    // oseba (za stolpce po osebah), favorited_at njen.
    supabase
      .from("song_favorites")
      .select("user_id, favorited_at, song:songs(*)")
      .neq("user_id", user.id)
      .then(({ data }) => {
        if (cancelled || !data) return;
        const rows = data as unknown as { user_id: string; favorited_at: string; song: Song | null }[];
        setOthersFavorites(
          rows
            .filter((r) => r.song && !r.song.review_pending)
            .map((r) => ({ ...(r.song as Song), user_id: r.user_id, favorite: true, favorited_at: r.favorited_at })),
        );
      });
    supabase.rpc("song_owner_names").then(({ data }) => {
      if (cancelled || !data) return;
      const map: Record<string, string> = {};
      for (const row of data as { user_id: string; name: string | null }[]) if (row.name) map[row.user_id] = row.name;
      setOwnerNames(map);
    });
    return () => {
      cancelled = true;
    };
  }, [user.id]);
  // Preverjeno špila je za vse uporabnike enak seznam kot pri Žigi
  // (VERIFIED_CANON_USER_ID): če je ista skladba preverjena pri več uporabnikih,
  // vedno zmaga njegova kopija (njegovi zamrznjeni časi), ne lastna; skladbe, ki
  // jih on nima preverjenih, ostanejo (ena kopija). Lastne pridejo iz songs (sproti).
  const verifiedSongs = useMemo(() => {
    const own = songs.filter((s) => s.verified_player_at);
    const all = [...own, ...verifiedAll.filter((s) => s.user_id !== LIBRARY_OWNER_ID)];
    const canon = all.filter((s) => s.user_id === VERIFIED_CANON_USER_ID);
    const canonKeys = new Set(canon.map((s) => songMatchKey(s)));
    const rest = dedupeShared(all.filter((s) => s.user_id !== VERIFIED_CANON_USER_ID && !canonKeys.has(songMatchKey(s))));
    return [...canon, ...rest];
  }, [songs, verifiedAll]);
  const [sharedJamError, setSharedJamError] = useState<string | null>(null);
  // "Mojih 20 skladb": osebni seznam za naučit do konca leta — isti vzorec
  // kot Jam (persist odprtost, iskalni izbirnik, "Skladbe ni" hitri vnos),
  // samo z own poljema (goal_added_at/goal_learned, goal_extras) in brez
  // "trenutna/naslednja" oznak, ker ne gre za živo sejo.
  const [goalOpen, setGoalOpen] = usePersistentBool("komadi:goal:open", false);
  // "Popravi skladbe": celostranski pogled s prijavljenimi skladbami (glej
  // reports zgoraj) — enak vzorec odprtosti kot Jam/Mojih 20 skladb.
  const [fixOpen, setFixOpen] = usePersistentBool("komadi:fix:open", false);
  // "Preverjeno špila": celostranski seznam preverjenih skladb (klik na kartico
  // statistike na domači strani) — enak vzorec kot ostale celostranske strani.
  const [verifiedOpen, setVerifiedOpen] = usePersistentBool("komadi:verified:open", false);
  // Stran "Znam" (domača stran, kartica pod Tuner): moje skladbe, ki jih znam.
  const [knownOpen, setKnownOpen] = usePersistentBool("komadi:known:open", false);
  // Iskanje na strani Preverjeno špila (samo po njenih skladbah; tudi listanje ‹ › v akordih gre po zadetkih).
  const [verifiedQuery, setVerifiedQuery] = useState("");
  // Iskanje na strani Pregled in odobritev (samo računalnik; samo po skladbah v pregledu).
  const [reviewQuery, setReviewQuery] = useState("");
  // Iskanje na strani Vsi komadi (samo po njenih skladbah).
  const [allPageQuery, setAllPageQuery] = useState("");
  // "Vse skladbe": celostranski seznam vse knjižnice (klik na kartico statistike).
  const [allSongsOpen, setAllSongsOpen] = usePersistentBool("komadi:allsongs:open", false);
  const [queueOpen, setQueueOpen] = usePersistentBool("komadi:queue:open", false);
  // "Arhiv priljubljenih": priljubljene preteklih mesecev (FavoritesMonth.tsx).
  const [favArchiveOpen, setFavArchiveOpen] = usePersistentBool("komadi:favarchive:open", false);
  // "Playliste": poimenovani seznami skladb (Playlists.tsx, tabeli playlists/playlist_songs).
  const [playlistsOpen, setPlaylistsOpen] = usePersistentBool("komadi:playlists:open", false);
  // Število playlist za kartico na domači strani — naloži se ob zagonu in vsakič,
  // ko se stran Playliste zapre (tam se lahko ustvarijo/izbrišejo).
  const [playlistCount, setPlaylistCount] = useState(0);
  useEffect(() => {
    if (playlistsOpen || !isSupabaseConfigured) return;
    let cancelled = false;
    supabase
      .from("playlists")
      .select("id", { count: "exact", head: true })
      .then(({ count }) => {
        if (!cancelled && count != null) setPlaylistCount(count);
      });
    return () => {
      cancelled = true;
    };
  }, [playlistsOpen]);
  // Isti localStorage ključ kot FiltersToggle/Filters v Filters.tsx — da lahko
  // "Počisti filtre" (glej handleBackFromFilter) zapre tudi panel s filtri.
  const [filtersOpen, setFiltersOpen] = usePersistentBool("komadi:filters:open", false);
  // Vrstni red seznama "Vsi Komadi" (gumb "Filter" desno od naslova, glej
  // SortMenu.tsx). Zapomnjeno čez osvežitev.
  const [songSort, setSongSort] = usePersistentString(
    "komadi:sort",
    "az",
    SONG_SORTS,
  );
  const [goalPickerOpen, setGoalPickerOpen] = useState(false);
  // Uglaševalec (kartica na domači strani; prej v meniju ⋮).
  const [tunerOpen, setTunerOpen] = useState(false);
  const [scalesOpen, setScalesOpen] = useState(false);
  // "Za začetnike" (gumb levo od iskanja, Beginners.tsx).
  const [beginnersOpen, setBeginnersOpen] = useState(false);
  // "Pišem" (lastne skladbe benda, SongWriter.tsx): celozaslonska stran, ostane odprta ob osvežitvi.
  const [writerOpen, setWriterOpen] = usePersistentBool("komadi:writer:open", false);
  const [ownSongCount, setOwnSongCount] = useState(0);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    supabase
      .from("own_songs")
      .select("id", { count: "exact", head: true })
      .then(({ count }) => {
        if (count != null) setOwnSongCount(count);
      });
  }, []);
  const [goalPickerQuery, setGoalPickerQuery] = useState("");
  const [goalExtras, setGoalExtras] = useState<GoalExtra[]>([]);
  const [goalQuickAddOpen, setGoalQuickAddOpen] = useState(false);
  const [goalQuickAddTitle, setGoalQuickAddTitle] = useState("");
  const [goalQuickAddAuthor, setGoalQuickAddAuthor] = useState("");
  const [goalQuickAddError, setGoalQuickAddError] = useState<string | null>(
    null,
  );
  const [prefillDraft, setPrefillDraft] = useState<{
    title: string;
    author: string;
  } | null>(null);
  const [authorFilter, setAuthorFilter] = useState<string | null>(null);
  // Položaj skrolanja na domači strani tik pred klikom na avtorja/obdobje/
  // žanr (Obdobja, Žanri, Predstavljeno, Avtorji) — gumb "Nazaj" se vrne na
  // to mesto, namesto da bi po vrnitvi ostal na vrhu strani.
  const homeScrollY = useRef(0);

  type PartialDimension = "genre" | "author" | "era" | "mood" | "origin";
  const [partialOpen, setPartialOpen] = useState(false);
  const [partialDimension, setPartialDimension] =
    useState<PartialDimension | null>(null);
  const [partialValue, setPartialValue] = useState("");
  const [partialAuthorOpen, setPartialAuthorOpen] = useState(false);
  const [partialError, setPartialError] = useState<string | null>(null);
  // Ali trenutni randomPick prihaja iz "Delno naključno" (izbran po merilu) —
  // v tem primeru mora "Izberi drugo" spet odpreti izbirni obrazec (isto
  // vedenje kot začetni klik na "Delno naključno"), namesto da izbere
  // popolnoma naključno skladbo iz cele baze kot pri navadnem "Naključno".
  const [randomPickFromPartial, setRandomPickFromPartial] = useState(false);
  // Seznam 5 naključnih skladb, prikazan pod trenutno naključno izbrano
  // kartico po kliku na gumb "5 ↻".
  const [randomFive, setRandomFive] = useState<Song[] | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      // Filter po user_id je obvezen: RLS pusti brati skladbe vseh
      // prijavljenih (zaradi "Skupno").
      const { data, error } = await supabase
        .from("songs")
        .select("*")
        .eq("user_id", LIBRARY_OWNER_ID)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) {
        setLoadError(error.message);
      } else {
        setSongs((prev) => [...(data as Song[]), ...prev.filter((x) => x.user_id !== LIBRARY_OWNER_ID)]);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  // Skupna "Delavnica": tuje skladbe v pregledu (review_pending) in s prijavo napake
  // (naložene ob zagonu, ob spremembi prijav in ob vsakem odprtju Pregleda / Popravi;
  // realtime na songs je filtriran na moje vrstice). V allSongs, a ne v knjižnici.
  const reportedIdsKey = useMemo(() => [...new Set(reports.map((r) => r.song_id))].sort().join(","), [reports]);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const ids = reportedIdsKey ? reportedIdsKey.split(",") : [];
      const { data, error } = await supabase
        .from("songs")
        .select("*")
        .neq("user_id", LIBRARY_OWNER_ID)
        .or(ids.length ? `review_pending.eq.true,id.in.(${ids.join(",")})` : "review_pending.eq.true");
      if (cancelled || error || !data) return;
      setSongs((prev) => [...prev.filter((x) => x.user_id === LIBRARY_OWNER_ID), ...(data as Song[])]);
    })();
    return () => {
      cancelled = true;
    };
  }, [user.id, reportedIdsKey, reviewOpen, fixOpen]);

  // Moje priljubljene (song_favorites): ob zagonu in sproti (druge naprave).
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    supabase
      .from("song_favorites")
      .select("song_id, favorited_at")
      .eq("user_id", user.id)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setMyFavorites(new Map((data as { song_id: string; favorited_at: string }[]).map((r) => [r.song_id, r.favorited_at])));
      });
    const channel = supabase
      .channel(`favorites-${user.id}`)
      .on<{ song_id: string; favorited_at: string; user_id: string }>(
        "postgres_changes",
        { event: "*", schema: "public", table: "song_favorites", filter: `user_id=eq.${user.id}` },
        (payload) => {
          setMyFavorites((m) => {
            const n = new Map(m);
            if (payload.eventType === "DELETE") {
              const id = (payload.old as { song_id?: string }).song_id;
              if (id) n.delete(id);
            } else n.set(payload.new.song_id, payload.new.favorited_at);
            return n;
          });
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [user.id]);

  // Moje "Znam" (song_known): ob zagonu in sproti (druge naprave).
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    supabase
      .from("song_known")
      .select("song_id, known_at")
      .eq("user_id", user.id)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setMyKnown(new Map((data as { song_id: string; known_at: string }[]).map((r) => [r.song_id, r.known_at])));
      });
    const channel = supabase
      .channel(`known-${user.id}`)
      .on<{ song_id: string; known_at: string; user_id: string }>(
        "postgres_changes",
        { event: "*", schema: "public", table: "song_known", filter: `user_id=eq.${user.id}` },
        (payload) => {
          setMyKnown((m) => {
            const n = new Map(m);
            if (payload.eventType === "DELETE") {
              const id = (payload.old as { song_id?: string }).song_id;
              if (id) n.delete(id);
            } else n.set(payload.new.song_id, payload.new.known_at);
            return n;
          });
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [user.id]);

  // Moj privat Jam (private_jam): ob zagonu in sproti (druge naprave).
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    type Row = { song_id: string; added_at: string; played: boolean };
    supabase
      .from("private_jam")
      .select("song_id, added_at, played")
      .eq("user_id", user.id)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setMyJam(new Map((data as Row[]).map((r) => [r.song_id, { added_at: r.added_at, played: r.played }])));
      });
    const channel = supabase
      .channel(`private-jam-${user.id}`)
      .on<Row & { user_id: string }>(
        "postgres_changes",
        { event: "*", schema: "public", table: "private_jam", filter: `user_id=eq.${user.id}` },
        (payload) => {
          setMyJam((m) => {
            const n = new Map(m);
            if (payload.eventType === "DELETE") {
              const id = (payload.old as { song_id?: string }).song_id;
              if (id) n.delete(id);
            } else n.set(payload.new.song_id, { added_at: payload.new.added_at, played: payload.new.played });
            return n;
          });
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [user.id]);

  useEffect(() => {
    if (!sharedOn || sharedSongs) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("songs")
        .select("*")
        .neq("user_id", user.id)
        .eq("review_pending", false);
      if (cancelled) return;
      if (error) setSharedError(error.message);
      else setSharedSongs(dedupeShared(data as Song[]));
    })();
    return () => {
      cancelled = true;
    };
  }, [sharedOn, sharedSongs, user.id]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("author_images")
        .select("author, image_url");
      if (cancelled || error || !data) return;
      setAuthorImages(
        Object.fromEntries(data.map((r) => [r.author, r.image_url])),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("song_reports")
        .select("*")
        .order("reported_at", { ascending: true });
      if (cancelled || error || !data) return;
      setReports(data as SongReport[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("queued_songs")
        .select("*")
        .order("added_at", { ascending: true });
      if (cancelled || error || !data) return;
      setQueuedSongs(data as QueuedSong[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("import_batches")
        .select("*")
        .order("created_at", { ascending: false });
      if (cancelled) return;
      // Brez migracije 0021 tabela ne obstaja — zavihka to pokažeta kot napako.
      if (error) setImportBatchesError(error.message);
      else if (data) setImportBatches(data as ImportBatch[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("jam_extras")
        .select("*")
        .order("added_at", { ascending: true });
      if (cancelled || error || !data) return;
      setJamExtras(data as JamExtra[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("goal_extras")
        .select("*")
        .order("added_at", { ascending: true });
      if (cancelled || error || !data) return;
      setGoalExtras(data as GoalExtra[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Realtime naročnina (glej supabase/migrations/0013_enable_realtime.sql):
  // vsaka sprememba `songs`/`jam_extras` (tudi tista, ki jo sproži kdo drug
  // v isti sobi med jam sessionom) se takoj zlije v lokalno stanje, brez
  // osvežitve strani. Lastne optimistične spremembe se ob echo dogodku samo
  // brez učinka prepišejo z isto vrednostjo.
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const channel = supabase
      .channel("songs-and-extras")
      .on<Song>(
        "postgres_changes",
        // Samo lastne skladbe — RLS bi sicer pošiljal spremembe vseh uporabnikov.
        { event: "*", schema: "public", table: "songs", filter: `user_id=eq.${LIBRARY_OWNER_ID}` },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const song = payload.new;
            setSongs((prev) =>
              prev.some((s) => s.id === song.id) ? prev : [song, ...prev],
            );
          } else if (payload.eventType === "UPDATE") {
            // Združi, ne zamenjaj: Postgres v realtime UPDATE ne pošlje velikih
            // (TOAST) stolpcev, ki se niso spremenili — npr. chords_text ob
            // posodobitvi copy_count — in skladba bi jih sicer izgubila.
            const song = payload.new;
            setSongs((prev) => prev.map((s) => (s.id === song.id ? { ...s, ...song } : s)));
          } else if (payload.eventType === "DELETE") {
            const id = payload.old.id;
            if (id) setSongs((prev) => prev.filter((s) => s.id !== id));
          }
        },
      )
      .on<JamExtra>(
        "postgres_changes",
        { event: "*", schema: "public", table: "jam_extras" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const extra = payload.new;
            setJamExtras((prev) =>
              prev.some((x) => x.id === extra.id) ? prev : [...prev, extra],
            );
          } else if (payload.eventType === "UPDATE") {
            const extra = payload.new;
            setJamExtras((prev) =>
              prev.map((x) => (x.id === extra.id ? extra : x)),
            );
          } else if (payload.eventType === "DELETE") {
            const id = payload.old.id;
            if (id) setJamExtras((prev) => prev.filter((x) => x.id !== id));
          }
        },
      )
      .on<GoalExtra>(
        "postgres_changes",
        { event: "*", schema: "public", table: "goal_extras" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const extra = payload.new;
            setGoalExtras((prev) =>
              prev.some((x) => x.id === extra.id) ? prev : [...prev, extra],
            );
          } else if (payload.eventType === "UPDATE") {
            const extra = payload.new;
            setGoalExtras((prev) =>
              prev.map((x) => (x.id === extra.id ? extra : x)),
            );
          } else if (payload.eventType === "DELETE") {
            const id = payload.old.id;
            if (id) setGoalExtras((prev) => prev.filter((x) => x.id !== id));
          }
        },
      )
      .on<SharedJamItem>(
        "postgres_changes",
        { event: "*", schema: "public", table: "shared_jam_items" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const item = payload.new;
            setSharedJamItems((prev) => (prev.some((x) => x.id === item.id) ? prev : [...prev, item]));
          } else if (payload.eventType === "UPDATE") {
            const item = payload.new;
            setSharedJamItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, ...item } : x)));
          } else if (payload.eventType === "DELETE") {
            const id = payload.old.id;
            if (id) setSharedJamItems((prev) => prev.filter((x) => x.id !== id));
          }
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [user.id]);

  async function handleSetAuthorImage(author: string, imageUrl: string | null) {
    const prev = authorImages;
    if (imageUrl) {
      setAuthorImages((m) => ({ ...m, [author]: imageUrl }));
      const { error } = await supabase
        .from("author_images")
        .upsert({ author, image_url: imageUrl });
      if (error) {
        setAuthorImages(prev);
        alert("Napaka pri shranjevanju slike: " + error.message);
      }
    } else {
      setAuthorImages((m) => {
        const next = { ...m };
        delete next[author];
        return next;
      });
      const { error } = await supabase
        .from("author_images")
        .delete()
        .eq("author", author);
      if (error) {
        setAuthorImages(prev);
        alert("Napaka pri brisanju slike: " + error.message);
      }
    }
  }

  const jamSongs = useMemo(
    () =>
      songs
        .filter((s) => s.jam_added_at)
        .sort((a, b) =>
          (a.jam_added_at ?? "").localeCompare(b.jam_added_at ?? ""),
        ),
    [songs],
  );

  // Jam prikazuje prave skladbe (jamSongs) in začasne "Skladbe ni" vnose
  // (jamExtras) v enem seznamu, razvrščenem po tem, kdaj je bil kateri dodan.
  type JamItem = {
    key: string;
    title: string;
    author: string;
    played: boolean;
  } & ({ kind: "song"; song: Song } | { kind: "extra"; extra: JamExtra });
  const jamItems = useMemo<JamItem[]>(() => {
    const items: (JamItem & { addedAt: string })[] = [
      ...jamSongs.map((song) => ({
        key: `song:${song.id}`,
        kind: "song" as const,
        song,
        title: song.title,
        author: song.author,
        played: song.jam_played,
        addedAt: song.jam_added_at ?? "",
      })),
      ...jamExtras.map((extra) => ({
        key: `extra:${extra.id}`,
        kind: "extra" as const,
        extra,
        title: extra.title,
        author: extra.author,
        played: extra.played,
        addedAt: extra.added_at,
      })),
    ];
    return items.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }, [jamSongs, jamExtras]);
  const privateBoardItems = useMemo<JamBoardItem[]>(
    () =>
      jamItems.map((item) => ({
        key: item.key,
        title: item.title,
        author: item.author,
        played: item.played,
        song: item.kind === "song" ? item.song : null,
      })),
    [jamItems],
  );
  const jamSongIds = useMemo(() => new Set(jamSongs.map((s) => s.id)), [jamSongs]);

  const goalSongs = useMemo(
    () =>
      songs
        .filter((s) => s.goal_added_at)
        .sort((a, b) =>
          (a.goal_added_at ?? "").localeCompare(b.goal_added_at ?? ""),
        ),
    [songs],
  );

  // "Mojih 20 skladb" prikazuje prave skladbe (goalSongs) in začasne
  // "Skladbe ni" vnose (goalExtras) v enem seznamu, enak vzorec kot JamItem.
  type GoalItem = {
    key: string;
    title: string;
    author: string;
    learned: boolean;
  } & ({ kind: "song"; song: Song } | { kind: "extra"; extra: GoalExtra });
  const goalItems = useMemo<GoalItem[]>(() => {
    const items: (GoalItem & { addedAt: string })[] = [
      ...goalSongs.map((song) => ({
        key: `song:${song.id}`,
        kind: "song" as const,
        song,
        title: song.title,
        author: song.author,
        learned: song.goal_learned,
        addedAt: song.goal_added_at ?? "",
      })),
      ...goalExtras.map((extra) => ({
        key: `extra:${extra.id}`,
        kind: "extra" as const,
        extra,
        title: extra.title,
        author: extra.author,
        learned: extra.learned,
        addedAt: extra.added_at,
      })),
    ];
    return items.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }, [goalSongs, goalExtras]);

  const goalPickerResults = useMemo(() => {
    const words = searchWords(goalPickerQuery);
    if (!words.length) return [];
    return songs
      .filter((s) => !s.goal_added_at)
      .filter((s) => matchesSearch(words, s.title, s.author))
      .slice(0, 20);
  }, [songs, goalPickerQuery]);

  // V načinu "Skupno" isti filtri veljajo za skladbe drugih uporabnikov.
  const filteredSongs = useMemo(() => {
    const words = searchWords(filters.search);
    return (sharedOn ? (sharedSongs ?? []) : songs).filter((s) => {
      if (!matchesSearch(words, s.title, s.author)) return false;
      if (filters.genres.length && !filters.genres.includes(s.genre))
        return false;
      if (filters.eras.length && !filters.eras.includes(s.era)) return false;
      if (filters.moods.length && (!s.mood || !filters.moods.includes(s.mood)))
        return false;
      if (
        filters.origins.length &&
        (!s.origin || !filters.origins.includes(s.origin))
      )
        return false;
      if (filters.favoriteOnly && !sharedOn && !s.favorite) return false;
      return true;
    });
  }, [songs, sharedOn, sharedSongs, filters]);

  // Skladbe drugih, ki jih že imam (isti naslov+avtor ali že uvožene).
  const myLibraryKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const s of allSongs) {
      if (s.user_id !== LIBRARY_OWNER_ID) continue;
      keys.add(songMatchKey(s));
      if (s.imported_from) keys.add(s.imported_from);
    }
    return keys;
  }, [allSongs]);
  const inMyLibrary = (s: Song) => myLibraryKeys.has(s.id) || myLibraryKeys.has(songMatchKey(s));

  function closeShared() {
    setSharedOn(false);
    setImportMessage(null);
  }
  useBackableOpen(sharedOn, closeShared);

  async function handleImportShared(list: Song[]) {
    const todo = list.filter((s) => !inMyLibrary(s));
    if (!todo.length) return;
    setImportBusy(true);
    setImportMessage(null);
    try {
      const imported = await importSharedSongs(todo);
      setSongs((prev) => [...imported.filter((n) => !prev.some((s) => s.id === n.id)), ...prev]);
      setImportMessage({
        text:
          imported.length === 1
            ? `"${imported[0].title}" je v tvoji knjižnici.`
            : `${imported.length} skladb je v tvoji knjižnici.`,
        error: false,
      });
    } catch (e) {
      setImportMessage({ text: `Uvoz ni uspel: ${(e as Error).message}`, error: true });
    }
    setImportBusy(false);
  }

  const displaySongs = useMemo(
    // Prijavljene skladbe so skrite (so na "Popravi skladbe") — razen med iskanjem,
    // da iskanje najde vse skladbe.
    () =>
      filteredSongs
        .filter((s) => !reportedSongIds.has(s.id) || searchWords(filters.search).length > 0)
        .sort(songComparator(songSort)),
    [filteredSongs, songSort, reportedSongIds, filters.search],
  );
  // Stran "Vse skladbe" (klik na kartico statistike): vsa knjižnica, isti vrstni red.
  const allSongsSorted = useMemo(() => {
    const words = searchWords(allPageQuery);
    return songs.filter((s) => matchesSearch(words, s.title, s.author)).sort(songComparator(songSort));
  }, [songs, songSort, allPageQuery]);
  const [allSongsVisible, setAllSongsVisible] = useState(RESULTS_PAGE);

  // Razpoloženja niso fiksen nabor: obrazcu ponudimo privzete predloge +
  // vsa že uporabljena (uporabniško dodana), filtru pa samo tista, ki jih
  // trenutno resnično ima kaka skladba (da ni praznih/neuporabnih čipov).
  const knownMoods = useMemo(() => {
    const extras = new Set<string>();
    for (const s of songs)
      if (s.mood && !(DEFAULT_MOODS as readonly string[]).includes(s.mood))
        extras.add(s.mood);
    return [
      ...DEFAULT_MOODS,
      ...Array.from(extras).sort((a, b) => a.localeCompare(b, "sl")),
    ];
  }, [songs]);

  const usedMoods = useMemo(() => {
    const set = new Set<string>();
    for (const s of songs) if (s.mood) set.add(s.mood);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "sl"));
  }, [songs]);

  // Izvor: enak vzorec kot razpoloženje — obrazcu privzeti predlogi + vsi že
  // uporabljeni, filtru samo tisti, ki jih trenutno resnično ima kaka skladba.
  const knownOrigins = useMemo(() => {
    const extras = new Set<string>();
    for (const s of songs)
      if (
        s.origin &&
        !(DEFAULT_ORIGINS as readonly string[]).includes(s.origin)
      )
        extras.add(s.origin);
    return [
      ...DEFAULT_ORIGINS,
      ...Array.from(extras).sort((a, b) => a.localeCompare(b, "sl")),
    ];
  }, [songs]);

  const usedOrigins = useMemo(() => {
    const set = new Set<string>();
    for (const s of songs) if (s.origin) set.add(s.origin);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "sl"));
  }, [songs]);

  // Za "Delno naključen" ponudimo v spustnih seznamih samo vrednosti, ki
  // jih dejansko ima vsaj ena skladba (da izbira ne vodi v prazen rezultat).
  const usedGenres = useMemo(
    () => GENRES.filter((g) => songs.some((s) => s.genre === g)),
    [songs],
  );
  const usedEras = useMemo(
    () => ERAS.filter((e) => songs.some((s) => s.era === e)),
    [songs],
  );
  const usedAuthors = useMemo(
    () =>
      Array.from(new Set(songs.map((s) => s.author))).sort((a, b) =>
        a.localeCompare(b, "sl"),
      ),
    [songs],
  );

  // Featured sekcije na domači strani: obdobja kronološko (kot v ERAS),
  // žanri po priljubljenosti (največ skladb najprej) — samo tisti, ki jih
  // dejansko ima vsaj ena skladba.
  const eraHighlights = useMemo(
    () =>
      ERAS.filter((e) => usedEras.includes(e)).map((era) => ({
        label: era,
        count: songs.filter((s) => s.era === era).length,
      })),
    [songs, usedEras],
  );
  const genreHighlights = useMemo(
    () =>
      usedGenres
        .map((genre) => ({
          label: genre,
          count: songs.filter((s) => s.genre === genre).length,
        }))
        .sort((a, b) => b.count - a.count),
    [songs, usedGenres],
  );

  // "Predstavljeno": vsak dan naključno (a ves dan stabilno) izbere dva
  // avtorja z vsaj tremi skladbami in za vsakega tri njegove skladbe.
  const featuredArtists = useMemo(
    () => pickDailyFeatured(songs, 4, 3),
    [songs],
  );

  // "Avtorji": vsi avtorji (največ skladb najprej), z avtorjevo sliko, če je
  // nastavljena (glej author_images / SongForm "Slika avtorja").
  const authorHighlights = useMemo(
    () =>
      usedAuthors
        .map((author) => ({
          label: author,
          count: songs.filter((s) => s.author === author).length,
        }))
        .sort(
          (a, b) => b.count - a.count || a.label.localeCompare(b.label, "sl"),
        ),
    [usedAuthors, songs],
  );

  // Naslov nad seznamom skladb: če je bilo izbrano natanko eno obdobje ali
  // en žanr (npr. s klikom na featured kartico), pove iz katerega.
  const songsHeading = useMemo(() => {
    if (filters.eras.length === 1 && filters.genres.length === 0) {
      return `Vsi komadi iz "${formatEraLabel(filters.eras[0])}"`;
    }
    if (filters.genres.length === 1 && filters.eras.length === 0) {
      return `Vsi komadi iz "${filters.genres[0]}"`;
    }
    return "Vsi Komadi";
  }, [filters.eras, filters.genres]);

  const PARTIAL_LABELS: Record<PartialDimension, string> = {
    genre: "Žanr",
    author: "Avtor",
    era: "Obdobje",
    mood: "Razpoloženje",
    origin: "Izvor",
  };

  const newestFirst = useMemo(
    () =>
      [...songs].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      ),
    [songs],
  );

  // Zavihek "Novo": nad neskončnim seznamom najprej 10 nedavno dodanih,
  // spodaj pa še skupine "Novo po ..." (avtor/obdobje/razpoloženje) — vsaka
  // skupina prikaže do 4 najnovejše skladbe, skupine same so razvrščene po
  // tem, katera ima najbolj nedavno dodano skladbo.
  const recentTop = useMemo(() => newestFirst.slice(0, 10), [newestFirst]);
  const newByAuthor = useMemo(
    () => groupByRecent(songs, (s) => s.author, 4, 4),
    [songs],
  );
  const newByEra = useMemo(
    () => groupByRecent(songs, (s) => s.era, 4, 4),
    [songs],
  );
  const newByMood = useMemo(
    () => groupByRecent(songs, (s) => s.mood, 4, 4),
    [songs],
  );

  const mostPopular = useMemo(
    () =>
      [...songs].sort((a, b) => {
        if (b.copy_count !== a.copy_count) return b.copy_count - a.copy_count;
        return (
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
      }),
    [songs],
  );

  function handleSaved(saved: Song, mode: "insert" | "update") {
    if (saved.favorite !== myFavorites.has(saved.id)) void setFavorite(saved.id, saved.favorite);
    if (mode === "insert") {
      setSongs((prev) => [saved, ...prev]);
      // Dodano iz čakalne vrste — vnos je obdelan, odstrani ga.
      if (queueAddingId) handleRemoveQueued(queueAddingId);
    } else {
      setSongs((prev) => prev.map((s) => (s.id === saved.id ? saved : s)));
      setRandomPick((p) => (p?.id === saved.id ? saved : p));
    }
    setShowForm(false);
    setEditing(null);
    setPrefillDraft(null);
    setQueueAddingId(null);
  }

  function handleEdit(song: Song) {
    setShowForm(false);
    setEditing(song);
    setPrefillDraft(null);
    setTimeout(
      () =>
        document
          .getElementById("song-form")
          ?.scrollIntoView({ behavior: "smooth", block: "center" }),
      50,
    );
  }

  async function refreshQueued() {
    const { data, error } = await supabase
      .from("queued_songs")
      .select("*")
      .order("added_at", { ascending: true });
    if (error) {
      setQueuedError(error.message);
      return;
    }
    setQueuedError(null);
    setQueuedSongs(data as QueuedSong[]);
  }

  async function handleRemoveQueued(id: string) {
    const prev = queuedSongs;
    setQueuedSongs((s) => s.filter((x) => x.id !== id));
    const { error } = await supabase.from("queued_songs").delete().eq("id", id);
    if (error) {
      setQueuedSongs(prev);
      setQueuedError(error.message);
    }
  }

  function openFavArchive() {
    setJamOpen(false);
    setGoalOpen(false);
    setFixOpen(false);
    setQueueOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
    setReviewOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setFavArchiveOpen(true);
    window.scrollTo({ top: 0 });
  }

  function openPlaylists() {
    setJamOpen(false);
    setGoalOpen(false);
    setFixOpen(false);
    setQueueOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setReviewOpen(false);
    setKnownOpen(false);
    setPlaylistsOpen(true);
    window.scrollTo({ top: 0 });
  }

  function openQueue() {
    setJamOpen(false);
    setGoalOpen(false);
    setFixOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setReviewOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
    setQueueOpen(true);
    refreshImportBatches();
    window.scrollTo({ top: 0 });
  }

  async function refreshImportBatches() {
    const { data, error } = await supabase
      .from("import_batches")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) {
      setImportBatchesError(error.message);
      return;
    }
    setImportBatchesError(null);
    setImportBatches(data as ImportBatch[]);
  }

  // "Dodaj v knjižnico" na strani Čakalna vrsta: celoten SongForm z
  // naslovom/avtorjem vnaprej izpolnjenim, izrisan pod vnosom.
  function handleAddQueuedToLibrary(q: QueuedSong) {
    setEditing(null);
    setShowForm(true);
    setPrefillDraft({ title: q.title, author: q.author });
    setQueueAddingId(q.id);
  }

  function handleReported(report: SongReport) {
    setReports((prev) => [...prev, report]);
  }

  async function refreshReports() {
    const { data, error } = await supabase
      .from("song_reports")
      .select("*")
      .order("reported_at", { ascending: true });
    if (error) {
      setReportsError(error.message);
      return;
    }
    setReportsError(null);
    setReports(data as SongReport[]);
  }

  async function handleSaveReportNote(report: SongReport) {
    const note = noteDraft.trim() || null;
    setNoteSaving(true);
    const { data, error } = await supabase
      .from("song_reports")
      .update({ note })
      .eq("id", report.id)
      .select("id");
    setNoteSaving(false);
    // Brez update politike (migracija 0019) RLS tiho ne posodobi ničesar.
    if (error || !data?.length) {
      setReportsError(error?.message ?? "Opisa ni bilo mogoče shraniti (manjka migracija 0019?).");
      return;
    }
    setReports((prev) => prev.map((r) => (r.id === report.id ? { ...r, note } : r)));
    setNoteEditId(null);
  }

  async function handleResolveReports(toResolve: SongReport[]) {
    const ids = toResolve.map((r) => r.id);
    const prev = reports;
    setReports((r) => r.filter((x) => !ids.includes(x.id)));
    const { error } = await supabase
      .from("song_reports")
      .delete()
      .in("id", ids);
    if (error) {
      setReports(prev);
      setReportsError(error.message);
    }
  }

  function openReview() {
    setJamOpen(false);
    setGoalOpen(false);
    setQueueOpen(false);
    setFixOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
    setReviewError(null);
    setReviewOpen(true);
    window.scrollTo({ top: 0 });
  }

  // Meni kartice → "Pregled in odobritev": skladbo vrne v pregled (skrije se iz
  // knjižnice, pokaže na strani Pregled in odobritev). Optimistično z vrnitvijo.
  async function handleSendToReview(song: Song) {
    if (!window.confirm(`Pošljem "${song.title}" v Pregled in odobritev? Do odobritve bo skrita iz knjižnice.`)) return;
    setSongs((prev) => prev.map((s) => (s.id === song.id ? { ...s, review_pending: true } : s)));
    const { error } = await supabase.from("songs").update({ review_pending: true }).eq("id", song.id);
    if (error) {
      setSongs((prev) => prev.map((s) => (s.id === song.id ? { ...s, review_pending: false } : s)));
      window.alert(`Pošiljanje v pregled ni uspelo: ${error.message}`);
    }
  }

  // "Pojdi na dno" (desno od razvrščanja nad seznamom): odpre seznam, naloži
  // vse strani (sicer je "dno" le konec prvih 40) in gladko odpelje na konec.
  function scrollToListBottom() {
    if (!sharedOn && !hasActiveFilters(filters) && !authorFilter && !songsVisible) setStoredSongsVisible("1");
    setResultsPage({ key: filtersKey, count: Infinity });
    setTimeout(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
    }, 80);
  }

  // "Odobri" (kind "approve") in "Vrni brez odobritve" ("return"): skladba gre iz
  // pregleda nazaj v knjižnico (review_pending = false). Vrnitev ne zahteva oznak
  // preverjanja in jih ne spreminja — za skladbe, ki so bile poslane v pregled,
  // a jih (še) ne preverjaš.
  async function handleApprove(list: Song[], kind: "approve" | "return" = "approve") {
    if (!list.length) return;
    const ids = list.map((s) => s.id);
    setReviewError(null);
    setApprovingIds((prev) => new Map([...prev, ...ids.map((id) => [id, kind] as const)]));
    const { error } = await supabase.from("songs").update({ review_pending: false }).in("id", ids);
    setApprovingIds((prev) => {
      const next = new Map(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    if (error) {
      setReviewError(`${kind === "approve" ? "Odobritev" : "Vrnitev"} ni uspela: ${error.message}`);
      return;
    }
    setSongs((prev) => prev.map((s) => (ids.includes(s.id) ? { ...s, review_pending: false } : s)));
  }

  // "Akordi preverjeni" / razveljavitev "Predvajalnik preverjen" na strani
  // Pregled in odobritev (potrditev predvajalnika je v Sam Špili ⚙, ker
  // zamrzne čase posnetka, ki igra). Optimistično z vrnitvijo ob napaki.
  async function handleVerify(song: Song, field: "verified_chords_at" | "verified_player_at", value: string | null) {
    const prev = song[field] ?? null;
    const apply = (v: string | null) => setSongs((list) => list.map((x) => (x.id === song.id ? { ...x, [field]: v } : x)));
    setReviewError(null);
    apply(value);
    const { error } = await supabase.from("songs").update({ [field]: value }).eq("id", song.id);
    if (error) {
      apply(prev);
      setReviewError(
        `Shranjevanje ni uspelo: ${error.message}${/verified_/.test(error.message) ? " — poženi migracijo 0035_add_verification.sql v Supabase." : ""}`,
      );
    }
  }
  // Skladba je pripravljena za odobritev šele z obema oznakama.
  const reviewReady = (s: Song) => !!s.verified_chords_at && !!s.verified_player_at;

  function openFix(songId?: string) {
    setJamOpen(false);
    setGoalOpen(false);
    setQueueOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setReviewOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
    setFixOpen(true);
    const song = songId ? songs.find((s) => s.id === songId) : undefined;
    if (song) handleEdit(song);
    else window.scrollTo({ top: 0 });
  }

  function handleFilterByAuthor(author: string) {
    homeScrollY.current = window.scrollY;
    setActiveView("list");
    setFilters({ ...emptyFilters, search: author });
    setAuthorFilter(author);
    // Telefon: "Skladbe izvajalca" takoj pod iskalnim poljem (kartice domače strani so skrite).
    // Iskanje ostane odprto tudi, ko ime pobrišeš — da vpišeš drugega avtorja.
    if (!isDesktop) {
      setSearchOpen(true);
      window.scrollTo({ top: 0 });
    }
  }

  function handleFiltersChange(f: FilterState) {
    setAuthorFilter(null);
    setFilters(f);
  }

  function handleHighlightEra(era: string) {
    homeScrollY.current = window.scrollY;
    setActiveView("list");
    setAuthorFilter(null);
    setFilters({ ...emptyFilters, eras: [era] });
  }

  function handleHighlightGenre(genre: string) {
    homeScrollY.current = window.scrollY;
    setActiveView("list");
    setAuthorFilter(null);
    setFilters({ ...emptyFilters, genres: [genre] });
  }

  // Klik na naslov "Bitne Tabs": "trdo" osveži aplikacijo (kot Ctrl+F5) in
  // se vrne na domačo stran — zapre Jam/Mojih 20/Filtre (sicer bi jih
  // usePersistentBool po osvežitvi spet odprl), izprazni predpomnilnik
  // service workerja (sw.js je stale-while-revalidate, zato bi navadna
  // osvežitev najprej pokazala staro verzijo) in stran ponovno naloži.
  async function handleHardRefresh() {
    try {
      for (const key of [
        "komadi:jam:open",
        "komadi:goal:open",
        "komadi:filters:open",
      ]) {
        window.localStorage.setItem(key, "0");
      }
    } catch {}
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {}
    window.scrollTo(0, 0);
    window.location.reload();
  }

  function handleBackFromFilter() {
    // Iskanje, odprto s klikom na avtorja, se z "Nazaj" zapre (kot prej).
    if (authorFilter) setSearchOpen(false);
    setAuthorFilter(null);
    setFilters(emptyFilters);
    setFiltersOpen(false);
    // Cel seznam, da je prejšnji položaj (lahko globoko v seznamu) spet dosegljiv.
    setResultsPage({ key: JSON.stringify(emptyFilters), count: Infinity });
    setTimeout(() => window.scrollTo({ top: homeScrollY.current }), 50);
  }

  function handleAddSimilar(song: SimilarSong) {
    setEditing(null);
    setShowForm(true);
    setPrefillDraft({ title: song.title, author: song.author });
    setTimeout(
      () =>
        document
          .getElementById("song-form")
          ?.scrollIntoView({ behavior: "smooth", block: "center" }),
      50,
    );
  }

  function closeForm() {
    setShowForm(false);
    setEditing(null);
    setPrefillDraft(null);
    setQueueAddingId(null);
  }

  function closeQuickAdd() {
    setQuickAddOpen(false);
    setQuickAddTitle("");
    setQuickAddAuthor("");
    setQuickAddError(null);
  }

  async function handleConfirmQuickAdd() {
    const title = quickAddTitle.trim();
    const author = quickAddAuthor.trim();
    if (!title || !author) {
      setQuickAddError("Vnesi naslov in avtorja.");
      return;
    }
    setQuickAddBusy(true);
    setQuickAddError(null);
    const error = await addToQueue(title, author);
    setQuickAddBusy(false);
    if (error) {
      setQuickAddError(error);
      return;
    }
    closeQuickAdd();
  }

  // Zapis v čakalno vrsto (queued_songs) — skupno za "Hitro" in "Glasovno".
  // Vrne sporočilo napake ali null.
  async function addToQueue(title: string, author: string): Promise<string | null> {
    const { data, error } = await supabase
      .from("queued_songs")
      .insert({ title, author })
      .select()
      .single();
    if (error) return error.message;
    if (data) setQueuedSongs((prev) => [...prev, data as QueuedSong]);
    return null;
  }

  // "Priljubljena" v meniju kartice (SongCard.tsx) — preklopi song.favorite
  // takoj lokalno, nato v bazi; ob napaki vrne prejšnjo vrednost.
  // Priljubljena je osebna (song_favorites); favorited_at določa mesec v
  // "Priljubljeno ta mesec" / arhivu.
  async function setFavorite(songId: string, on: boolean) {
    const at = new Date().toISOString();
    const prevAt = myFavorites.get(songId);
    const apply = (value: string | undefined) => {
      setMyFavorites((m) => {
        const n = new Map(m);
        if (value) n.set(songId, value);
        else n.delete(songId);
        return n;
      });
      const patch = { favorite: !!value, favorited_at: value ?? null };
      setRandomPick((p) => (p?.id === songId ? { ...p, ...patch } : p));
      setRandomFive((list) => list?.map((x) => (x.id === songId ? { ...x, ...patch } : x)) ?? null);
    };
    apply(on ? (prevAt ?? at) : undefined);
    const { error } = on
      ? await supabase.from("song_favorites").upsert({ user_id: user.id, song_id: songId, favorited_at: prevAt ?? at })
      : await supabase.from("song_favorites").delete().eq("user_id", user.id).eq("song_id", songId);
    if (error) {
      apply(prevAt);
      alert("Napaka pri shranjevanju priljubljene: " + error.message);
    }
  }
  async function handleToggleFavorite(song: Song) {
    await setFavorite(song.id, !myFavorites.has(song.id));
  }

  // "Znam" v meniju kartice: osebni seznam (song_known); optimistično, ob napaki nazaj.
  async function handleToggleKnown(song: Song) {
    const prevAt = myKnown.get(song.id);
    const apply = (value: string | undefined) => {
      setMyKnown((m) => {
        const n = new Map(m);
        if (value) n.set(song.id, value);
        else n.delete(song.id);
        return n;
      });
      const patch = { known_at: value ?? null };
      setRandomPick((p) => (p?.id === song.id ? { ...p, ...patch } : p));
      setRandomFive((list) => list?.map((x) => (x.id === song.id ? { ...x, ...patch } : x)) ?? null);
    };
    const on = !prevAt;
    apply(on ? new Date().toISOString() : undefined);
    const { error } = on
      ? await supabase.from("song_known").upsert({ user_id: user.id, song_id: song.id })
      : await supabase.from("song_known").delete().eq("user_id", user.id).eq("song_id", song.id);
    if (error) {
      apply(prevAt);
      alert("Napaka pri shranjevanju (Znam): " + error.message);
    }
  }

  // Privat Jam je oseben (private_jam); ob napaki se vrne prejšnje stanje.
  function patchMyJam(songId: string, value: { added_at: string; played: boolean } | undefined) {
    setMyJam((m) => {
      const n = new Map(m);
      if (value) n.set(songId, value);
      else n.delete(songId);
      return n;
    });
  }
  async function handleAddToJam(song: Song) {
    const jamAddedAt = new Date().toISOString();
    const prev = myJam.get(song.id);
    patchMyJam(song.id, { added_at: jamAddedAt, played: false });
    const { error } = await supabase
      .from("private_jam")
      .upsert({ user_id: user.id, song_id: song.id, added_at: jamAddedAt, played: false });
    if (error) {
      patchMyJam(song.id, prev);
      return;
    }
    recordJamHistory({ song_id: song.id, title: song.title, author: song.author, added_at: jamAddedAt });
  }

  // Vsako dodajanje v Jam se zapiše tudi v arhiv (jam_history), ki ostane po
  // odstranitvi iz Jama. Neuspeh zapisa ne ustavi dodajanja v Jam.
  async function recordJamHistory(entry: Omit<JamHistoryEntry, "id">) {
    const { data } = await supabase.from("jam_history").insert(entry).select().single();
    if (data) setJamHistory((h) => [...h, data as JamHistoryEntry]);
  }

  async function openJamArchive() {
    setJamArchiveOpen(true);
    setJamShared(false);
    const { data, error } = await supabase
      .from("jam_history")
      .select("*")
      .order("added_at", { ascending: true });
    if (error) {
      setJamHistoryError(error.message);
      return;
    }
    setJamHistoryError(null);
    setJamHistory(data as JamHistoryEntry[]);
  }

  async function handleToggleJamPlayed(song: Song) {
    const prev = myJam.get(song.id);
    if (!prev) return;
    patchMyJam(song.id, { ...prev, played: !prev.played });
    const { error } = await supabase
      .from("private_jam")
      .update({ played: !prev.played })
      .eq("user_id", user.id)
      .eq("song_id", song.id);
    if (error) patchMyJam(song.id, prev);
  }

  async function handleRemoveFromJam(song: Song) {
    const prev = myJam.get(song.id);
    patchMyJam(song.id, undefined);
    const { error } = await supabase.from("private_jam").delete().eq("user_id", user.id).eq("song_id", song.id);
    if (error) patchMyJam(song.id, prev);
  }

  // "Skladbe ni" — hiter vnos naslova/avtorja, ki gre samo v Jam (ločena
  // tabela jam_extras), ne v glavno knjižnico songs.
  async function addJamExtra(title: string, author: string): Promise<string | null> {
    const { data, error } = await supabase
      .from("jam_extras")
      .insert({ title, author })
      .select()
      .single();
    if (error || !data) return error?.message ?? "Napaka pri dodajanju.";
    setJamExtras((s) => [...s, data as JamExtra]);
    recordJamHistory({ song_id: null, title, author, added_at: (data as JamExtra).added_at });
    return null;
  }

  async function handleToggleJamExtraPlayed(extra: JamExtra) {
    const nextPlayed = !extra.played;
    setJamExtras((s) =>
      s.map((x) => (x.id === extra.id ? { ...x, played: nextPlayed } : x)),
    );
    await supabase
      .from("jam_extras")
      .update({ played: nextPlayed })
      .eq("id", extra.id);
  }

  async function handleRemoveJamExtra(extra: JamExtra) {
    setJamExtras((s) => s.filter((x) => x.id !== extra.id));
    await supabase.from("jam_extras").delete().eq("id", extra.id);
  }

  // --- Skupni Jam --------------------------------------------------------
  // Skladbe drugih uporabnikov v Skupnem Jamu (za akorde): naloži manjkajoče.
  useEffect(() => {
    const missing = [
      ...new Set(
        sharedJamItems
          .map((x) => x.song_id)
          .filter((id): id is string => !!id && !allSongs.some((s) => s.id === id) && !(id in sharedJamSongs)),
      ),
    ];
    if (!missing.length) return;
    let cancelled = false;
    supabase
      .from("songs")
      .select("*")
      .in("id", missing)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setSharedJamSongs((prev) => ({ ...prev, ...Object.fromEntries((data as Song[]).map((s) => [s.id, s])) }));
      });
    return () => {
      cancelled = true;
    };
  }, [sharedJamItems, allSongs, sharedJamSongs]);
  const sharedJamSong = (id: string | null) =>
    id ? (allSongs.find((s) => s.id === id) ?? sharedJamSongs[id] ?? null) : null;
  // Ime za krogec z začetnicami pri drugih uporabnikih.
  const myDisplayName = fullNameFor(user) || user.email || null;
  const sortedSharedJamItems = [...sharedJamItems].sort((a, b) => a.added_at.localeCompare(b.added_at));
  const sharedBoardItems: JamBoardItem[] = sortedSharedJamItems.map((item) => ({
    key: item.id,
    title: item.title,
    author: item.author,
    played: item.played,
    song: sharedJamSong(item.song_id),
    addedByName: item.added_by_name,
  }));
  const sharedJamSongIds = new Set(sharedJamItems.flatMap((x) => (x.song_id ? [x.song_id] : [])));
  // Kdo ima trenutno odprt Skupni Jam (Supabase Realtime Presence, nič v bazi):
  // krogci z začetnicami pod gumbom "Skupni Jam". Naročen, ko je Jam odprt —
  // vidiš prisotne tudi iz osebnega Jama; javiš se (track) samo, dokler imaš
  // odprt Skupni Jam.
  const [jamPresence, setJamPresence] = useState<{ id: string; name: string; guest?: boolean }[]>([]);
  // Gumb Deli (Skupni Jam): povezava za goste brez računa (src/lib/guestLink.ts).
  const [shareMsg, setShareMsg] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const shareTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shareJamWithGuests = async () => {
    const res = await createGuestLink();
    if ("url" in res) return setShareUrl(res.url);
    setShareMsg(res.error);
    clearTimeout(shareTimerRef.current);
    shareTimerRef.current = setTimeout(() => setShareMsg(""), 5000);
  };
  const presenceChannelRef = useRef<RealtimeChannel | null>(null);
  const presenceTrackRef = useRef(false);
  const presenceNameRef = useRef(myDisplayName ?? "");
  useEffect(() => {
    presenceTrackRef.current = jamOpen && jamShared && !jamArchiveOpen;
    presenceNameRef.current = myDisplayName ?? "";
  });
  useEffect(() => {
    if (!jamOpen) return;
    const channel = supabase.channel("shared-jam-presence", { config: { presence: { key: user.id } } });
    channel
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{ name: string; guest?: boolean }>();
        setJamPresence(Object.entries(state).map(([id, metas]) => ({ id, name: metas[0]?.name ?? "", guest: !!metas[0]?.guest })));
      })
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        presenceChannelRef.current = channel;
        if (presenceTrackRef.current) channel.track({ name: presenceNameRef.current });
      });
    return () => {
      presenceChannelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, [jamOpen, user.id]);
  const presenceTracking = jamOpen && jamShared && !jamArchiveOpen;
  useEffect(() => {
    const channel = presenceChannelRef.current;
    if (!channel) return;
    if (presenceTracking) channel.track({ name: myDisplayName ?? "" });
    else channel.untrack();
  }, [presenceTracking, myDisplayName]);
  const presenceDots =
    jamOpen && jamPresence.length > 0 ? (
      <div className="flex -space-x-1.5" aria-label={`V Skupnem Jamu: ${jamPresence.map((p) => p.name).join(", ")}`}>
        {jamPresence.slice(0, 6).map((p) => (
          <span
            key={p.id}
            title={p.id === user.id ? `${p.name} (ti)` : p.guest ? `${p.name} (gost)` : p.name}
            style={{ backgroundColor: authorAccentHex(p.name || "?") }}
            className={`flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-semibold text-white ring-2 ring-neutral-50 dark:ring-neutral-900 ${p.guest ? "outline-dashed outline-1 outline-offset-1 outline-fuchsia-400" : ""}`}
          >
            {initialsOf(p.name)}
          </span>
        ))}
        {jamPresence.length > 6 && (
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-neutral-500 text-[9px] font-semibold text-white ring-2 ring-neutral-50 dark:ring-neutral-900">
            +{jamPresence.length - 6}
          </span>
        )}
      </div>
    ) : null;

  // --- Skupni pogled akordov (Skupni Jam) --------------------------------
  // Kdor prvi v Skupnem Jamu odpre akorde, vodi; ostali (ki sledijo) vidijo
  // isto skladbo na isti višini, njegov Smart play in celozaslonski način.
  // Supabase Realtime Broadcast, nič v bazi (src/lib/sharedChordsView.ts).
  // mode = način pregledovalnika pri vodji ("samspili" = Sam Špili, null = navaden).
  type SharedLeader = { id: string; name: string; songId: string; since: number; view: LocalView | null; seen: number; mode?: "samspili" | null };
  // Vodja = ta zavihek, ne uporabnik: z istim računom na dveh napravah bi druga
  // naprava vodjevo sporočilo vzela za svoje in pošiljala svoj pogled (gost je
  // utripal med Sam Špili in akordi).
  const [viewerId] = useState(() => `${user.id}:${Math.random().toString(36).slice(2, 10)}`);
  const [sharedLeader, setSharedLeader] = useState<SharedLeader | null>(null);
  const [followingLeader, setFollowingLeader] = useState(true);
  const viewChannelRef = useRef<RealtimeChannel | null>(null);
  const sharedLeaderRef = useRef<SharedLeader | null>(null);
  const followingRef = useRef(true);
  // Odprtje/zaprtje, ki ga je sprožilo sledenje (ne moj klik).
  const expectedOpenRef = useRef<string | null | undefined>(undefined);
  const lastSentRef = useRef(0);
  const lastViewRef = useRef<LocalView | null>(null);
  const amLeader = sharedLeader?.id === viewerId;
  const openChordsModeRef = useRef(openChordsMode);
  useEffect(() => {
    sharedLeaderRef.current = sharedLeader;
    followingRef.current = followingLeader;
    openChordsModeRef.current = openChordsMode;
  });
  // Odpri akorde kot vodja (isti način — Sam Špili ali navaden), če še niso tako odprti.
  const openLikeLeader = (songId: string, mode: "samspili" | null | undefined) => {
    let open: string | null = null;
    let openMode: string | null = null;
    try {
      open = window.localStorage.getItem("komadi:chords:open");
      openMode = window.localStorage.getItem("komadi:chords:mode");
    } catch {}
    if (open === songId && (openMode ?? null) === (mode ?? null)) return;
    // Samo menjava načina iste skladbe ne sproži dogodka "odprtje" (onStore), zato brez pričakovanja.
    if (open !== songId) expectedOpenRef.current = songId;
    openChordsViewer(songId, mode ?? undefined);
  };
  const sendView = (msg: SharedViewMessage) =>
    viewChannelRef.current?.send({ type: "broadcast", event: "view", payload: msg });
  const sendLeaderView = (view: LocalView | null) => {
    const me = sharedLeaderRef.current;
    if (!me || me.id !== viewerId || !view) return;
    // Sam Špili: napredek v vrstici posodobljen na trenutek pošiljanja (zamik
    // omejevanja pošiljanja in srčni utrip bi ga sicer poslali zastarelega).
    let ss = view.ss;
    if (ss?.playing && ss.rate > 0) {
      const late = (Date.now() - lastViewAtRef.current) / 1000;
      ss = { ...ss, p: Math.min(1, ss.p + ss.rate * late), ...(ss.nhIn != null ? { nhIn: Math.max(0, ss.nhIn - late) } : {}) };
    }
    sendView({ type: "view", leaderId: viewerId, leaderName: myDisplayName ?? "", songId: me.songId, since: me.since, mode: openChordsModeRef.current === "samspili" ? "samspili" : null, ...view, ...(ss ? { ss } : {}) });
  };
  // Pogled vodje (ChordsViewer onLocalView): pošlji največ ~10× na sekundo, zadnjega vedno.
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastViewAtRef = useRef(0);
  const onLeaderView = (view: LocalView) => {
    lastViewRef.current = view;
    lastViewAtRef.current = Date.now();
    const wait = 90 - (Date.now() - lastSentRef.current);
    clearTimeout(sendTimerRef.current);
    const flush = () => {
      lastSentRef.current = Date.now();
      sendLeaderView(lastViewRef.current);
    };
    if (wait <= 0) flush();
    else sendTimerRef.current = setTimeout(flush, wait);
  };
  useEffect(() => {
    if (!presenceTracking) return;
    const channel = supabase.channel("shared-jam-view", { config: { broadcast: { self: false } } });
    channel
      .on("broadcast", { event: "view" }, ({ payload }) => {
        const msg = payload as SharedViewMessage;
        const current = sharedLeaderRef.current;
        if (msg.type === "close") {
          if (current?.id !== msg.leaderId) return;
          publishRemoteView(null);
          setSharedLeader(null);
          if (followingRef.current) {
            expectedOpenRef.current = null;
            closeChordsViewer();
          }
          return;
        }
        // "Vodi prvi": ob sočasnem odprtju ostane tisti, ki je začel prej.
        const stale = !current || Date.now() - current.seen > SHARED_VIEW_STALE_MS;
        const earlier = current && (msg.since < current.since || (msg.since === current.since && msg.leaderId < current.id));
        if (!(stale || current.id === msg.leaderId || earlier)) return;
        // Pogled gre mimo React stanja (publishRemoteView); stanje vodje se
        // spremeni samo, ko je drug vodja, skladba ali način — sicer bi vsako
        // sporočilo na novo izrisalo celo stran in zatikalo drsenje sledilca.
        publishRemoteView(msg.songId, msg);
        const mode = msg.mode ?? null;
        if (current && !stale && current.id === msg.leaderId && current.name === msg.leaderName && current.songId === msg.songId && current.since === msg.since && (current.mode ?? null) === mode) {
          current.seen = Date.now();
          current.view = msg;
        } else {
          setSharedLeader({ id: msg.leaderId, name: msg.leaderName, songId: msg.songId, since: msg.since, view: msg, seen: Date.now(), mode });
        }
        if (followingRef.current) openLikeLeader(msg.songId, msg.mode);
      })
      .subscribe((status) => {
        // Ob (ponovnem) vstopu v Skupni Jam: privzeto sledim, brez starega vodje.
        if (status !== "SUBSCRIBED") return;
        setFollowingLeader(true);
        publishRemoteView(null);
        setSharedLeader(null);
      });
    viewChannelRef.current = channel;
    // Srčni utrip vodje in odstranitev vodje brez utripa.
    const beat = setInterval(() => {
      const me = sharedLeaderRef.current;
      if (me?.id === viewerId) sendLeaderView(lastViewRef.current);
      else if (me && Date.now() - me.seen > SHARED_VIEW_STALE_MS) {
        publishRemoteView(null);
        setSharedLeader(null);
      }
    }, SHARED_VIEW_HEARTBEAT_MS);
    return () => {
      clearInterval(beat);
      clearTimeout(sendTimerRef.current);
      if (sharedLeaderRef.current?.id === viewerId) sendView({ type: "close", leaderId: viewerId });
      viewChannelRef.current = null;
      supabase.removeChannel(channel);
      sharedLeaderRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presenceTracking, viewerId]);
  // Moje odprtje/zaprtje akordov (klik), ne tisto iz sledenja: odprtje brez
  // aktivnega vodje → vodim; če vodja že je → sledenje se ustavi (moja izbira).
  useEffect(() => {
    if (!presenceTracking) return;
    let prev: string | null = null;
    try {
      prev = window.localStorage.getItem("komadi:chords:open");
    } catch {}
    const onStore = () => {
      let open: string | null = null;
      try {
        open = window.localStorage.getItem("komadi:chords:open");
      } catch {}
      if (open === prev) return;
      prev = open;
      if (expectedOpenRef.current !== undefined && expectedOpenRef.current === open) {
        expectedOpenRef.current = undefined;
        return;
      }
      expectedOpenRef.current = undefined;
      const leader = sharedLeaderRef.current;
      const leaderActive = !!leader && (leader.id === viewerId || Date.now() - leader.seen <= SHARED_VIEW_STALE_MS);
      if (open) {
        if (!leaderActive || leader?.id === viewerId) {
          const since = leader?.id === viewerId ? leader.since : Date.now();
          const next = { id: viewerId, name: myDisplayName ?? "", songId: open, since, view: null, seen: Date.now() };
          sharedLeaderRef.current = next;
          setSharedLeader(next);
          lastViewRef.current = null;
        } else {
          setFollowingLeader(false);
        }
      } else if (leader?.id === viewerId) {
        sendView({ type: "close", leaderId: viewerId });
        sharedLeaderRef.current = null;
        setSharedLeader(null);
      } else if (leaderActive) {
        setFollowingLeader(false);
      }
    };
    window.addEventListener("komadi-storage", onStore);
    return () => window.removeEventListener("komadi-storage", onStore);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presenceTracking, viewerId]);
  // Skladba vodje iz tuje knjižnice: naloži jo, da se akordi lahko odprejo.
  const leaderSongId = sharedLeader && !amLeader ? sharedLeader.songId : null;
  useEffect(() => {
    if (!leaderSongId || allSongs.some((x) => x.id === leaderSongId) || leaderSongId in sharedJamSongs) return;
    let cancelled = false;
    supabase
      .from("songs")
      .select("*")
      .eq("id", leaderSongId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) setSharedJamSongs((prev) => ({ ...prev, [data.id]: data as Song }));
      });
    return () => {
      cancelled = true;
    };
  }, [leaderSongId, allSongs, sharedJamSongs]);
  // Spet sledi vodji (gumb "Sledi" v pregledovalniku ali na strani Skupnega Jama).
  const followLeader = () => {
    if (!sharedLeader) return;
    setFollowingLeader(true);
    openLikeLeader(sharedLeader.songId, sharedLeader.mode);
  };
  const leaderSong = sharedLeader
    ? (allSongs.find((x) => x.id === sharedLeader.songId) ?? sharedJamSongs[sharedLeader.songId] ?? null)
    : null;
  const viewerShared: SharedViewProp | undefined = !presenceTracking
    ? undefined
    : amLeader
      ? { role: "leader", onLocalView: onLeaderView }
      : sharedLeader && followingLeader
        ? {
            role: "follower",
            leaderName: sharedLeader.name,
            onStopFollowing: () => setFollowingLeader(false),
          }
        : sharedLeader
          ? {
              role: "paused",
              leaderName: sharedLeader.name,
              onFollow: followLeader,
            }
          : undefined;
  // Naloži ob odprtju Jama (tudi po osvežitvi); naprej skrbi realtime.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("shared_jam_items")
        .select("*")
        .order("added_at", { ascending: true });
      if (cancelled) return;
      setSharedJamError(error ? error.message : null);
      if (data) setSharedJamItems(data as SharedJamItem[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [jamOpen]);

  async function addToSharedJam(song: Song | null, title: string, author: string): Promise<string | null> {
    const { data, error } = await supabase
      .from("shared_jam_items")
      .insert({ song_id: song?.id ?? null, title, author, added_by_name: myDisplayName })
      .select()
      .single();
    if (error || !data) return error?.message ?? "Napaka pri dodajanju.";
    setSharedJamItems((prev) => (prev.some((x) => x.id === data.id) ? prev : [...prev, data as SharedJamItem]));
    return null;
  }
  // "Dodaj v Skupni Jam" iz menija kartice (SongCard, FavoriteCard); skladbe,
  // ki je že v Skupnem Jamu, ne doda znova.
  function handleAddToSharedJam(song: Song) {
    if (sharedJamItems.some((x) => x.song_id === song.id)) return;
    addToSharedJam(song, song.title, song.author);
  }
  async function handleToggleSharedJamPlayed(id: string) {
    const item = sharedJamItems.find((x) => x.id === id);
    if (!item) return;
    const played = !item.played;
    setSharedJamItems((prev) => prev.map((x) => (x.id === id ? { ...x, played } : x)));
    const { error } = await supabase.from("shared_jam_items").update({ played }).eq("id", id);
    if (error) setSharedJamItems((prev) => prev.map((x) => (x.id === id ? { ...x, played: item.played } : x)));
  }
  // "Preuredi seznam": vrstni red Jama je čas dodajanja (jam_added_at / added_at),
  // zato premik skladbe le prerazporedi te čase — nova razporeditev dobi iste
  // čase v novem vrstnem redu (enaki časi razmaknjeni za 1 ms). Posodobijo se
  // samo vrstice, ki so se spremenile; drugi jih dobijo prek realtime.
  function reorderTimes(list: { key: string; addedAt: string }[], key: string, delta: -1 | 1) {
    const from = list.findIndex((x) => x.key === key);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= list.length) return [];
    const order = list.slice();
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    const times = list.map((x) => new Date(x.addedAt || 0).getTime()).sort((a, b) => a - b);
    for (let k = 1; k < times.length; k++) if (times[k] <= times[k - 1]) times[k] = times[k - 1] + 1;
    return order
      .map((x, k) => ({ key: x.key, addedAt: new Date(times[k]).toISOString() }))
      .filter((_, k) => new Date(order[k].addedAt || 0).getTime() !== times[k]);
  }
  async function handleMovePrivateJam(key: string, delta: -1 | 1) {
    const changes = reorderTimes(
      jamItems.map((x) => ({ key: x.key, addedAt: x.kind === "song" ? (x.song.jam_added_at ?? "") : x.extra.added_at })),
      key,
      delta,
    );
    if (!changes.length) return;
    const prevJam = myJam;
    const prevExtras = jamExtras;
    const songTimes = new Map(changes.filter((c) => c.key.startsWith("song:")).map((c) => [c.key.slice(5), c.addedAt]));
    const extraTimes = new Map(changes.filter((c) => c.key.startsWith("extra:")).map((c) => [c.key.slice(6), c.addedAt]));
    setMyJam((m) => {
      const n = new Map(m);
      for (const [id, t] of songTimes) {
        const cur = n.get(id);
        if (cur) n.set(id, { ...cur, added_at: t });
      }
      return n;
    });
    setJamExtras((prev) => prev.map((x) => (extraTimes.has(x.id) ? { ...x, added_at: extraTimes.get(x.id)! } : x)));
    const results = await Promise.all([
      ...[...songTimes].map(([id, t]) => supabase.from("private_jam").update({ added_at: t }).eq("user_id", user.id).eq("song_id", id)),
      ...[...extraTimes].map(([id, t]) => supabase.from("jam_extras").update({ added_at: t }).eq("id", id)),
    ]);
    if (results.some((r) => r.error)) {
      setMyJam(prevJam);
      setJamExtras(prevExtras);
    }
  }
  async function handleMoveSharedJam(id: string, delta: -1 | 1) {
    const changes = reorderTimes(sortedSharedJamItems.map((x) => ({ key: x.id, addedAt: x.added_at })), id, delta);
    if (!changes.length) return;
    const prev = sharedJamItems;
    const times = new Map(changes.map((c) => [c.key, c.addedAt]));
    setSharedJamItems((cur) => cur.map((x) => (times.has(x.id) ? { ...x, added_at: times.get(x.id)! } : x)));
    const results = await Promise.all([...times].map(([itemId, t]) => supabase.from("shared_jam_items").update({ added_at: t }).eq("id", itemId)));
    if (results.some((r) => r.error)) setSharedJamItems(prev);
  }
  async function handleRemoveSharedJam(id: string) {
    const prev = sharedJamItems;
    setSharedJamItems((items) => items.filter((x) => x.id !== id));
    const { error } = await supabase.from("shared_jam_items").delete().eq("id", id);
    if (error) setSharedJamItems(prev);
  }

  async function handleAddToGoal(song: Song) {
    const goalAddedAt = new Date().toISOString();
    setSongs((s) =>
      s.map((x) =>
        x.id === song.id
          ? { ...x, goal_added_at: goalAddedAt, goal_learned: false }
          : x,
      ),
    );
    setGoalPickerOpen(false);
    setGoalPickerQuery("");
    await supabase
      .from("songs")
      .update({ goal_added_at: goalAddedAt, goal_learned: false })
      .eq("id", song.id);
  }

  async function handleToggleGoalLearned(song: Song) {
    const nextLearned = !song.goal_learned;
    setSongs((s) =>
      s.map((x) =>
        x.id === song.id ? { ...x, goal_learned: nextLearned } : x,
      ),
    );
    await supabase
      .from("songs")
      .update({ goal_learned: nextLearned })
      .eq("id", song.id);
  }

  async function handleRemoveFromGoal(song: Song) {
    setSongs((s) =>
      s.map((x) =>
        x.id === song.id
          ? { ...x, goal_added_at: null, goal_learned: false }
          : x,
      ),
    );
    await supabase
      .from("songs")
      .update({ goal_added_at: null, goal_learned: false })
      .eq("id", song.id);
  }

  // "Skladbe ni" na seznamu "Mojih 20" — enak vzorec kot handleAddJamExtra.
  async function handleAddGoalExtra() {
    const title = goalQuickAddTitle.trim();
    const author = goalQuickAddAuthor.trim();
    if (!title || !author) {
      setGoalQuickAddError("Naslov in avtor sta obvezna.");
      return;
    }
    const { data, error } = await supabase
      .from("goal_extras")
      .insert({ title, author })
      .select()
      .single();
    if (error || !data) {
      setGoalQuickAddError(error?.message ?? "Napaka pri dodajanju.");
      return;
    }
    setGoalExtras((s) => [...s, data as GoalExtra]);
    setGoalQuickAddOpen(false);
    setGoalQuickAddTitle("");
    setGoalQuickAddAuthor("");
    setGoalQuickAddError(null);
  }

  async function handleToggleGoalExtraLearned(extra: GoalExtra) {
    const nextLearned = !extra.learned;
    setGoalExtras((s) =>
      s.map((x) => (x.id === extra.id ? { ...x, learned: nextLearned } : x)),
    );
    await supabase
      .from("goal_extras")
      .update({ learned: nextLearned })
      .eq("id", extra.id);
  }

  async function handleRemoveGoalExtra(extra: GoalExtra) {
    setGoalExtras((s) => s.filter((x) => x.id !== extra.id));
    await supabase.from("goal_extras").delete().eq("id", extra.id);
  }

  // Sistemski gumb "Nazaj" (Android) naj se za te poglede obnaša enako kot
  // klik na njihov obstoječi gumb za zapiranje/nazaj (glej
  // src/lib/useBackableOpen.ts).
  // Iskanje: prvi Nazaj zapre tipkovnico (sistem, polje ostane v fokusu), drugi
  // zapre iskanje — z vpisanim besedilom ga počisti filter spodaj (in izgubi
  // fokus), prazno polje v fokusu pa ima svoj vnos, sicer bi Nazaj zaprl PWA.
  useBackableOpen(
    hasActiveFilters(filters) || Boolean(authorFilter),
    () => {
      handleBackFromFilter();
      searchInputRef.current?.blur();
    },
  );
  useBackableOpen(searchFocused && !hasActiveFilters(filters) && !authorFilter, () => {
    searchInputRef.current?.blur();
    setSearchFocused(false);
  });
  useBackableOpen(activeView !== "list", () => setActiveView("list"));
  useBackableOpen(showForm || editing !== null, closeForm);
  useBackableOpen(addChoiceOpen, () => setAddChoiceOpen(false));
  useBackableOpen(quickAddOpen, closeQuickAdd);
  useBackableOpen(voiceAddOpen, () => setVoiceAddOpen(false));
  useBackableOpen(jamOpen, () => setJamOpen(false));
  useBackableOpen(jamOpen && jamArchiveOpen, () => setJamArchiveOpen(false));
  // Skupni Jam: Nazaj vrne na osebni Jam.
  useBackableOpen(jamOpen && jamShared && !jamArchiveOpen, () => setJamShared(false));
  useBackableOpen(jamOpen && jamReorder, () => setJamReorder(false));
  // Privat Jam / Skupni Jam (JamModeToggle): vedno je izbran eden; izbira zapre arhiv.
  // Računalnik (lg): iskanje je v glavi (kot na predogledu), na telefonu v
  // vrstici pod njo — vedno samo eno polje, da searchInputRef kaže nanj.
  const isDesktop = useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia("(min-width: 1024px)");
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia("(min-width: 1024px)").matches,
    () => false,
  );
  // "/" kjerkoli (razen v polju za vnos) skoči v iskanje.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable='true']"))) return;
      if (!searchInputRef.current) return;
      e.preventDefault();
      searchInputRef.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Iskanje po skladbah ene strani (Preverjeno špila, Vsi komadi): v vrstici z
  // glavno navigacijo, desno od Domov / Jam; isti slog kot iskanje na domači strani.
  function renderPageSearch(value: string, onChange: (v: string) => void, label: string) {
    return (
      <div className="relative w-full lg:w-72">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500 dark:text-neutral-400">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          enterKeyHint="search"
          placeholder="Išči skladbo ali avtorja"
          aria-label={label}
          className="w-full rounded-full border border-neutral-300 bg-white py-2 pl-10 pr-9 text-sm text-neutral-800 placeholder-neutral-500 transition focus:border-neutral-400 focus:outline-none dark:border-white/10 dark:text-neutral-200 dark:bg-white/[0.05] dark:focus:border-white/20 dark:focus:bg-white/[0.1]"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label="Počisti iskanje"
            title="Počisti iskanje"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-300"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    );
  }
  // Gumb "Za začetnike" (računalnik: levo od iskalnega polja; telefon: v MainNav levo od lupe).
  function renderBeginnersButton() {
    return (
      <button
        type="button"
        onClick={() => setBeginnersOpen(true)}
        aria-label="Za začetnike"
        title="Za začetnike"
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-neutral-300 px-3 text-sm text-neutral-700 transition hover:bg-neutral-100 dark:border-white/10 dark:text-neutral-200 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-sky-500 dark:text-sky-400">
          <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" />
          <path d="M22 10v6" />
          <path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5" />
        </svg>
        <span className="hidden xl:inline">Za začetnike</span>
      </button>
    );
  }

  function renderSearchBox(className: string) {
    return (
      <div className={className}>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500 dark:text-neutral-400"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  ref={searchInputRef}
                  value={filters.search}
                  onChange={(e) =>
                    handleFiltersChange({ ...filters, search: e.target.value })
                  }
                  onFocus={() => setSearchFocused(true)}
                  onBlur={(e) => {
                    setSearchFocused(false);
                    if (!e.currentTarget.value) setSearchOpen(false);
                  }}
                  // Enter na telefonski tipkovnici zapre tipkovnico (rezultati so že spodaj).
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  enterKeyHint="search"
                  disabled={!isSupabaseConfigured}
                  aria-label="Išči po naslovu ali avtorju"
                  className="w-full rounded-full border border-neutral-300 bg-white py-2 pl-10 pr-9 text-sm text-neutral-800 transition focus:border-neutral-400 focus:outline-none disabled:opacity-40 dark:border-white/10 dark:text-neutral-200 dark:bg-white/[0.05] dark:focus:border-white/20 dark:focus:bg-white/[0.1]"
                />
                {/* Placeholder as an overlay so it can be shorter on phones
                    (a native placeholder can't change text per breakpoint). */}
                {!filters.search && (
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-9 top-1/2 -translate-y-1/2 whitespace-nowrap text-sm text-neutral-500 lg:left-10 ${
                      isSupabaseConfigured ? "" : "opacity-40"
                    }`}
                  >
                    <span className="lg:hidden">Išči</span>
                    <span className="hidden lg:inline">
                      Išči skladbo ali avtorja
                    </span>
                  </span>
                )}
                {/* ✕ znotraj polja, čisto desno: viden že ob kliku v polje (fokus) ali z
                    vpisanim besedilom; počisti iskanje in ga zapre (izgubi fokus). onPointerDown
                    prepreči, da bi polje izgubilo fokus (in se ✕ skril), preden se klik zgodi. */}
                {/* Računalnik: namig za bližnjico "/" (fokus v iskanje). */}
                {!searchWide && (
                  <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-neutral-300 px-1.5 text-[10px] leading-4 text-neutral-500 lg:block dark:border-white/10">
                    /
                  </kbd>
                )}
                {searchWide && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => {
                      handleFiltersChange({ ...filters, search: "" });
                      searchInputRef.current?.blur();
                      setSearchFocused(false);
                      setSearchOpen(false);
                    }}
                    aria-label="Zapri iskanje"
                    title="Zapri iskanje"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-300"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-3.5 w-3.5"
                    >
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </button>
                )}
      </div>
    );
  }

  // Glavna navigacija (Domov · Jam · Skupno; Playliste prek kartice na domači strani). Druge celozaslonske
  // strani (Mojih 20, Popravi, Pregled …) nimajo zavihka — takrat ni aktiven noben.
  const activeNav: MainNavTab | null = jamOpen
    ? "jam"
    : playlistsOpen
      ? "playlists"
      : goalOpen || fixOpen || queueOpen || favArchiveOpen || reviewOpen || verifiedOpen || allSongsOpen || knownOpen
        ? null
        : sharedOn
          ? "shared"
          : "home";
  const phoneSearchShown = searchOpen || filters.search !== "";
  // Ikona za iskanje (telefon): odpre vrstico in takoj fokusira polje — v istem
  // dotiku (flushSync), sicer telefon ne odpre tipkovnice. Z drugih strani
  // najprej skoči na domačo stran; ponoven dotik zapre in počisti iskanje.
  function handlePhoneSearch() {
    const onHome = activeNav === "home" || activeNav === "shared";
    if (onHome && phoneSearchShown) {
      handleFiltersChange({ ...filters, search: "" });
      searchInputRef.current?.blur();
      setSearchOpen(false);
      return;
    }
    flushSync(() => {
      if (!onHome) handleMainNav("home");
      setSearchOpen(true);
    });
    searchInputRef.current?.focus();
  }
  function closeFullPages() {
    setJamOpen(false);
    setGoalOpen(false);
    setFixOpen(false);
    setQueueOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setReviewOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
  }
  function handleMainNav(tab: MainNavTab) {
    if (tab === "home") {
      closeFullPages();
      if (sharedOn) closeShared();
      setActiveView("list");
      window.scrollTo({ top: 0 });
    } else if (tab === "jam") {
      if (sharedOn) closeShared();
      closeFullPages();
      setJamOpen(true);
      window.scrollTo({ top: 0 });
    } else if (tab === "playlists") {
      if (sharedOn) closeShared();
      openPlaylists();
    } else if (!sharedOn || activeNav !== "shared") {
      closeFullPages();
      setActiveView("list");
      setSharedError(null);
      if (!sharedOn) {
        setSharedSongs(null);
        setSharedOn(true);
      }
      window.scrollTo({ top: 0 });
    }
  }

  // Kartice statistike in pozdrav: na domači strani brez filtrov (tudi med
  // pogledom Novo/Popularno, da se mreža ne premika).
  const showHomeStats =
    isSupabaseConfigured && !loading && !loadError && !sharedOn && !authorFilter && !hasActiveFilters(filters);
  const activeFilterCount =
    filters.genres.length + filters.eras.length + filters.moods.length + filters.origins.length + (filters.favoriteOnly ? 1 : 0);

  function openAllSongs() {
    closeFullPages();
    if (sharedOn) closeShared();
    setActiveView("list");
    setAllSongsVisible(RESULTS_PAGE);
    setAllSongsOpen(true);
    window.scrollTo({ top: 0 });
  }

  function openVerified() {
    closeFullPages();
    if (sharedOn) closeShared();
    setActiveView("list");
    setVerifiedOpen(true);
    window.scrollTo({ top: 0 });
  }

  function openKnown() {
    closeFullPages();
    if (sharedOn) closeShared();
    setActiveView("list");
    setKnownOpen(true);
    window.scrollTo({ top: 0 });
  }

  // Domača stran (statistika, desni stolpec): odpre Skupni Jam.
  function openSharedJam() {
    setGoalOpen(false);
    setFixOpen(false);
    setQueueOpen(false);
    setFavArchiveOpen(false);
    setVerifiedOpen(false);
    setAllSongsOpen(false);
    setReviewOpen(false);
    setPlaylistsOpen(false);
    setKnownOpen(false);
    selectJamMode(true);
    setJamOpen(true);
    window.scrollTo({ top: 0 });
  }

  function selectJamMode(shared: boolean) {
    setJamArchiveOpen(false);
    setJamShared(shared);
  }
  useBackableOpen(goalOpen, () => setGoalOpen(false));
  useBackableOpen(fixOpen, () => setFixOpen(false));
  useBackableOpen(queueOpen, () => setQueueOpen(false));
  useBackableOpen(reviewOpen, () => setReviewOpen(false));
  useBackableOpen(favArchiveOpen, () => setFavArchiveOpen(false));
  useBackableOpen(verifiedOpen, () => setVerifiedOpen(false));
  useBackableOpen(allSongsOpen, () => setAllSongsOpen(false));
  useBackableOpen(playlistsOpen, () => setPlaylistsOpen(false));
  useBackableOpen(knownOpen, () => setKnownOpen(false));
  useBackableOpen(goalPickerOpen, () => setGoalPickerOpen(false));

  // Obrazec za urejanje se izriše takoj pod kartico skladbe, ki jo urejamo
  // (ne na vrhu strani), da uporabnika ne "vrže" nazaj na vrh ob kliku.
  function renderEditForm(song: Song) {
    if (editing?.id !== song.id) return null;
    return (
      <div id="song-form" className="mt-3!">
        <SongForm
          key={editing.id}
          initial={editing}
          knownMoods={knownMoods}
          knownOrigins={knownOrigins}
          authorImages={authorImages}
          onSetAuthorImage={handleSetAuthorImage}
          onSaved={handleSaved}
          onClose={closeForm}
        />
      </div>
    );
  }

  async function handleDelete(id: string) {
    if (!confirm("Izbrišem to skladbo iz baze?")) return;
    const prev = allSongs;
    setSongs((s) => s.filter((song) => song.id !== id));
    const { error } = await supabase.from("songs").delete().eq("id", id);
    if (error) {
      setSongs(prev);
      alert("Napaka pri brisanju: " + error.message);
    }
    if (randomPick?.id === id) setRandomPick(null);
  }

  // "Popularno" šteje klike na gumba "UG Tabs" in "PDF akordi" (glej
  // SongCard.tsx, onChordsClick) — ne več klik na kartico.
  async function handleChordsClick(song: Song) {
    const nextCount = (song.copy_count ?? 0) + 1;
    setSongs((s) =>
      s.map((x) => (x.id === song.id ? { ...x, copy_count: nextCount } : x)),
    );
    await supabase
      .from("songs")
      .update({ copy_count: nextCount })
      .eq("id", song.id);
  }

  function pickRandom() {
    const pool = !sharedOn && filteredSongs.length ? filteredSongs : songs;
    setRandomPickFromPartial(false);
    setRandomFive(null);
    if (!pool.length) {
      setRandomPick(null);
      return;
    }
    const choice = pool[Math.floor(Math.random() * pool.length)];
    setRandomPick(choice);
  }

  // "Izberi drugo" na naključno izbrani kartici: za navadno "Naključno" izbere
  // novo naključno skladbo, za "Delno naključno" pa nazaj odpre izbirni
  // obrazec (isto kot začetni klik na "Delno naključno"), ker mora uporabnik
  // spet ročno izbrati vrednost merila.
  function handlePickAnother() {
    if (randomPickFromPartial) {
      setRandomPick(null);
      setRandomFive(null);
      handlePartialStart();
      return;
    }
    pickRandom();
  }

  // Gumb "5 ↻" ob trenutno naključno izbrani kartici: prikaže (in ob
  // ponovnem kliku znova premeša) seznam 5 naključnih skladb iz istega
  // nabora kot navadno "Naključno" (upošteva aktivne filtre, če obstajajo).
  function pickRandomFive() {
    const pool = !sharedOn && filteredSongs.length ? filteredSongs : songs;
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    setRandomFive(shuffled.slice(0, 5));
  }

  function handlePartialStart() {
    const dims: PartialDimension[] = [
      "genre",
      "author",
      "era",
      "mood",
      "origin",
    ];
    const dim = dims[Math.floor(Math.random() * dims.length)];
    setPartialDimension(dim);
    setPartialValue("");
    setPartialError(null);
    setPartialOpen(true);
  }

  function handlePartialConfirm() {
    if (!partialDimension) return;
    const value = partialValue.trim();
    if (!value) {
      setPartialError("Vnesi vrednost.");
      return;
    }

    const pool = songs.filter((s) => {
      switch (partialDimension) {
        case "genre":
          return s.genre === value;
        case "era":
          return s.era === value;
        case "mood":
          return s.mood === value;
        case "origin":
          return s.origin === value;
        case "author": {
          // Mehko ujemanje: vsaka beseda iz vnosa se mora pojaviti nekje v
          // imenu avtorja (ni treba vnesti celega imena/vseh besed v enakem
          // vrstnem redu) — namesto strogega ujemanja celotnega niza.
          const authorLower = s.author.toLowerCase();
          const queryWords = value.toLowerCase().split(/\s+/).filter(Boolean);
          return queryWords.every((w) => authorLower.includes(w));
        }
      }
    });

    if (!pool.length) {
      setPartialError(
        `Nobena skladba ne ustreza: ${PARTIAL_LABELS[partialDimension]} = "${value}".`,
      );
      return;
    }

    const choice = pool[Math.floor(Math.random() * pool.length)];
    setRandomPick(choice);
    setRandomPickFromPartial(true);
    setPartialOpen(false);
  }

  // Klik kamorkoli izven gumbov Novo/Popularno ali njunega prikaznega
  // območja zapre pogled nazaj na navaden seznam — samo na računalniku; na
  // telefonu se zapreta le z gumbom ali Android Back.
  useEffect(() => {
    if (activeView === "list" || !isDesktop) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement;
      if (
        target.closest("[data-view-toggle]") ||
        target.closest("[data-view-section]") ||
        target.closest("[data-view-portal]")
      ) {
        return;
      }
      setActiveView("list");
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [activeView, isDesktop]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-3 pb-8 space-y-6 lg:max-w-4xl lg:pt-5 xl:max-w-6xl">
      <header className="relative flex items-center justify-between">
        {/* Računalnik: glavna navigacija na sredini med naslovom "Bitne Tabs" in
            iskanjem — desni del glave je širši od naslova, zato je zamaknjena levo
            od sredine strani (5 rem pri lg, kjer je iskanje w-56; 7 rem pri xl, w-72).
            Enaka pozicija na straneh Domov, Jam in Skupno; na drugih
            celozaslonskih straneh je pod glavo. */}
        {(activeNav === "home" || activeNav === "shared" || activeNav === "jam") && (
          <MainNav
            active={activeNav}
            onSelect={handleMainNav}
            disabled={!isSupabaseConfigured}
            className="absolute left-1/2 z-10 hidden -translate-x-[calc(50%+5rem)] lg:flex xl:-translate-x-[calc(50%+7rem)]"
          />
        )}
        {jamOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
              >
                <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                {jamShared && !jamArchiveOpen ? "Bitne Jam!" : "Privat Jam!"}
              </span>
            </h1>
            {/* Desno: Nazaj in zobnik z nastavitvami Jama. */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setJamOpen(false);
                  setJamArchiveOpen(false);
                }}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-fuchsia-600 dark:text-neutral-300 dark:hover:text-fuchsia-400"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-4 w-4 shrink-0"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
                Nazaj
              </button>
              {jamShared && !jamArchiveOpen && (
                <button
                  type="button"
                  onClick={shareJamWithGuests}
                  title="Pošlji povezavo ljudem brez računa — v brskalniku vidijo iste akorde (velja 24 ur)"
                  className="hidden items-center gap-1.5 rounded-full px-2.5 py-1.5 text-sm font-medium text-neutral-600 transition hover:text-fuchsia-600 lg:inline-flex dark:text-neutral-300 dark:hover:text-fuchsia-400"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0">
                    <circle cx="18" cy="5" r="3" />
                    <circle cx="6" cy="12" r="3" />
                    <circle cx="18" cy="19" r="3" />
                    <path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" />
                  </svg>
                  Deli
                </button>
              )}
              <JamSettingsMenu
                onReorder={jamArchiveOpen ? undefined : () => setJamReorder(true)}
                onShare={jamShared && !jamArchiveOpen ? shareJamWithGuests : undefined}
              />
              {shareUrl && (
                <ShareSheet url={shareUrl} text={GUEST_SHARE_TEXT} title="Povabi v Skupni Jam" onClose={() => setShareUrl(null)} />
              )}
              {shareMsg && (
                <span role="status" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-neutral-900 px-4 py-2 text-sm text-white shadow-lg">
                  {shareMsg}
                </span>
              )}
            </div>
          </>
        ) : goalOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-amber-600 dark:text-amber-400"
              >
                <circle cx="12" cy="12" r="10" />
                <circle cx="12" cy="12" r="6" />
                <circle cx="12" cy="12" r="2" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Mojih 20 skladb
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setGoalOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-amber-600 dark:text-neutral-300 dark:hover:text-amber-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : playlistsOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-yellow-600 dark:text-yellow-400"
              >
                <path d="M16 6H3" />
                <path d="M12 12H3" />
                <path d="M12 18H3" />
                <path d="M21 15V6" />
                <circle cx="18.5" cy="15.5" r="2.5" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Playliste
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setPlaylistsOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-yellow-600 dark:text-neutral-300 dark:hover:text-yellow-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : allSongsOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-neutral-500 dark:text-neutral-300"
              >
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Vse skladbe
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setAllSongsOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-neutral-900 dark:text-neutral-300 dark:hover:text-white"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : knownOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-green-500 dark:text-green-400"
              >
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
                <path d="m9 9.5 2 2 4-4" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Znam
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setKnownOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-green-600 dark:text-neutral-300 dark:hover:text-green-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : verifiedOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-orange-500 dark:text-orange-400"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="m10 8 6 4-6 4V8z" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Preverjeno špila
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setVerifiedOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-orange-600 dark:text-neutral-300 dark:hover:text-orange-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : favArchiveOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-amber-500 dark:text-amber-400"
              >
                <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Arhiv priljubljenih
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setFavArchiveOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-amber-600 dark:text-neutral-300 dark:hover:text-amber-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : queueOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
              >
                <path d="M21 15V6" />
                <path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
                <path d="M12 12H3" />
                <path d="M16 6H3" />
                <path d="M12 18H3" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Čakalna vrsta
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-fuchsia-600 dark:text-neutral-300 dark:hover:text-fuchsia-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : reviewOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-teal-600 dark:text-teal-400"
              >
                <path d="M21.8 10A10 10 0 1 1 17 3.34" />
                <path d="m9 11 3 3L22 4" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Pregled in odobritev
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setReviewOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-teal-600 dark:text-neutral-300 dark:hover:text-teal-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : fixOpen ? (
          <>
            <h1 className="flex items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-6 w-6 shrink-0 text-yellow-500 dark:text-yellow-400"
              >
                <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
              </svg>
              <span className="text-2xl font-semibold tracking-tight text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                Popravi skladbe
              </span>
            </h1>
            <button
              type="button"
              onClick={() => setFixOpen(false)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-600 hover:text-yellow-600 dark:text-neutral-300 dark:hover:text-yellow-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
              Nazaj
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-6">
              <h1>
                <button
                  type="button"
                  onClick={handleHardRefresh}
                  title="Osveži aplikacijo"
                  className="flex items-center gap-2 text-left"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-6 w-6 shrink-0 text-emerald-600 dark:text-neutral-200"
                  >
                    <path d="m11.9 12.1 4.514-4.514" />
                    <path d="M20.1 2.3a1 1 0 0 0-1.4 0l-1.114 1.114A2 2 0 0 0 17 4.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 17.828 7h1.344a2 2 0 0 0 1.414-.586L21.7 5.3a1 1 0 0 0 0-1.4z" />
                    <path d="m6 16 2 2" />
                    <path d="M8.23 9.85A3 3 0 0 1 11 8a5 5 0 0 1 5 5 3 3 0 0 1-1.85 2.77l-.92.38A2 2 0 0 0 12 18a4 4 0 0 1-4 4 6 6 0 0 1-6-6 4 4 0 0 1 4-4 2 2 0 0 0 1.85-1.23z" />
                  </svg>
                  <span className="text-2xl font-semibold tracking-[0.015em] text-neutral-900 drop-shadow-[0_1px_3px_rgba(0,0,0,0.15)] dark:font-light dark:text-white dark:drop-shadow-none">
                    Bitne Tabs
                  </span>
                </button>
              </h1>
            </div>
            <div className="flex items-center gap-2">
              {isDesktop && renderBeginnersButton()}
              {isDesktop && renderSearchBox("relative w-56 xl:w-72")}
              <button
                onClick={() => {
                  if (voiceAddOpen) {
                    setVoiceAddOpen(false);
                  } else if (quickAddOpen) {
                    closeQuickAdd();
                  } else if (showForm || editing) {
                    closeForm();
                  } else if (addChoiceOpen) {
                    setAddChoiceOpen(false);
                  } else {
                    setEditing(null);
                    setPrefillDraft(null);
                    setAddChoiceOpen(true);
                  }
                }}
                disabled={!isSupabaseConfigured}
                aria-label="Dodaj skladbo"
                title="Dodaj skladbo"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-emerald-500/50 bg-transparent text-emerald-600 transition hover:bg-emerald-500/10 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.05] dark:text-neutral-100 dark:hover:bg-white/[0.1]"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-[18px] w-[18px] shrink-0"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              <div>
                <SettingsMenu
                  user={user}
                  onImported={(imported) =>
                    setSongs((prev) => [...imported, ...prev])
                  }
                  onOpenGoal={() => {
                    setJamOpen(false);
                    setFixOpen(false);
                    setQueueOpen(false);
                    setFavArchiveOpen(false);
                    setVerifiedOpen(false);
                    setAllSongsOpen(false);
                    setReviewOpen(false);
                    setPlaylistsOpen(false);
                    setKnownOpen(false);
                    setGoalOpen(true);
                  }}
                  queuedSongs={queuedSongs}
                  queuedError={queuedError}
                  onRemoveQueued={handleRemoveQueued}
                  onOpenQueue={openQueue}
                  reports={reports}
                  reportsError={reportsError}
                  onRefreshLists={() => {
                    refreshReports();
                    refreshQueued();
                  }}
                  onOpenFix={openFix}
                  onOpenReview={openReview}
                  reviewCount={reviewSongs.length}
                  onOpenFavArchive={openFavArchive}
                  onOpenJamArchive={() => {
                    setGoalOpen(false);
                    setFixOpen(false);
                    setQueueOpen(false);
                    setFavArchiveOpen(false);
                    setVerifiedOpen(false);
                    setAllSongsOpen(false);
                    setReviewOpen(false);
                    setPlaylistsOpen(false);
                    setKnownOpen(false);
                    setJamOpen(true);
                    openJamArchive();
                    window.scrollTo({ top: 0 });
                  }}
                  favArchiveMonthCount={favoriteArchiveMonths(songs).length}
                  // "Skupno" skrit: ena skupna knjižnica za vse (0038).
                  onOpenShared={undefined}
                  sharedOn={sharedOn}
                />
              </div>
            </div>
          </>
        )}
      </header>

      {(() => {
        const nav = (cls: string) => (
          <MainNav
            active={activeNav}
            onSelect={handleMainNav}
            disabled={!isSupabaseConfigured}
            onSearch={handlePhoneSearch}
            onBeginners={() => setBeginnersOpen(true)}
            searchActive={phoneSearchShown && (activeNav === "home" || activeNav === "shared")}
            className={`${cls} w-full lg:w-fit ${activeNav === "home" || activeNav === "shared" || activeNav === "jam" ? "lg:hidden" : ""}`}
          />
        );
        const pageSearch = verifiedOpen
          ? renderPageSearch(verifiedQuery, setVerifiedQuery, "Išči po preverjenih skladbah")
          : allSongsOpen
            ? renderPageSearch(allPageQuery, setAllPageQuery, "Išči po vseh skladbah")
            : reviewOpen
              ? <div className="hidden lg:block">{renderPageSearch(reviewQuery, setReviewQuery, "Išči po skladbah v pregledu")}</div>
              : null;
        return pageSearch ? (
          <div className="mt-3! flex flex-col gap-3 lg:flex-row lg:items-center">
            {nav("")}
            {pageSearch}
          </div>
        ) : (
          nav("mt-3!")
        );
      })()}

      {/* Napredni urejevalnik besedila z akordi (portal čez cel zaslon) — odpre ga
          "Uredi besedilo" na straneh Popravi skladbe in Pregled in odobritev. */}
      {chordsEditSong && (
        <ChordsTextEditor
          song={chordsEditSong}
          focus={editorFocus}
          onClose={() => {
            setChordsEditSong(null);
            setEditorFocus(null);
            if (editorFromViewer) {
              setEditorFromViewer(false);
              openChordsViewer(chordsEditSong.id);
            }
          }}
          onSaved={(chordsText) =>
            setSongs((prev) =>
              prev.map((x) => (x.id === chordsEditSong.id ? { ...x, chords_text: chordsText } : x)),
            )
          }
        />
      )}

      {jamOpen ? (
        <div className="mt-3! space-y-4">
          {/* Privat/Skupni Jam, Arhiv (računalnik) in kdo je v Skupnem Jamu (Presence). */}
          <div className="flex flex-wrap items-center gap-2">
            <JamModeToggle shared={jamShared && !jamArchiveOpen} onSelect={selectJamMode} />
            <button
              type="button"
              onClick={() => (jamArchiveOpen ? setJamArchiveOpen(false) : openJamArchive())}
              aria-pressed={jamArchiveOpen}
              title={jamArchiveOpen ? "Nazaj na trenutni Jam" : "Arhiv preteklih Jamov"}
              className={`hidden items-center gap-1.5 rounded-full lg:inline-flex border border-fuchsia-500/40 px-4 py-1.5 text-sm font-medium transition ${
                jamArchiveOpen
                  ? "bg-fuchsia-600 text-white"
                  : "text-neutral-600 hover:bg-fuchsia-500/10 hover:text-fuchsia-600 dark:text-neutral-300 dark:hover:text-fuchsia-400"
              }`}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <rect width="20" height="5" x="2" y="3" rx="1" />
                <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
                <path d="M10 12h4" />
              </svg>
              Arhiv
            </button>
            {presenceDots && (
              <div className="ml-1 flex items-center gap-2 whitespace-nowrap text-xs text-neutral-500 dark:text-neutral-400">
                <span className="hidden lg:inline">Trenutno v Jamu:</span>
                {presenceDots}
              </div>
            )}
          </div>
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />

          {jamArchiveOpen ? (
            <JamArchive
              entries={jamHistory}
              songs={songs}
              error={jamHistoryError}
              renderSongCard={(song) => (
                <>
                  <SongCard
                    song={song}
                    authorImage={authorImages[song.author] ?? null}
                    onEdit={handleEdit}
                    onFilterAuthor={(author) => {
                      setJamOpen(false);
                      setJamArchiveOpen(false);
                      handleFilterByAuthor(author);
                    }}
                    onAddToJam={handleAddToJam}
                    onAddToSharedJam={handleAddToSharedJam}
                    onChordsClick={handleChordsClick}
                    onReported={handleReported}
                    onSendToReview={handleSendToReview}
                    onToggleFavorite={handleToggleFavorite}
                    onToggleKnown={handleToggleKnown}
                  />
                  {renderEditForm(song)}
                </>
              )}
            />
          ) : (
          <>
          {jamShared ? (
            <>
              {sharedJamError && <p className="text-sm text-red-600 dark:text-red-400">{sharedJamError}</p>}
              {sharedLeader && !amLeader && !followingLeader && (
                <button
                  type="button"
                  onClick={followLeader}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-fuchsia-500/50 bg-fuchsia-500/10 px-4 py-2.5 text-left text-sm text-neutral-800 transition hover:bg-fuchsia-500/20 dark:text-neutral-200"
                >
                  <span className="min-w-0 truncate">
                    <span className="font-semibold">{sharedLeader.name}</span> ima odprte akorde
                    {leaderSong ? `: ${leaderSong.title}` : ""}
                  </span>
                  <span className="shrink-0 rounded-full bg-fuchsia-600 px-3 py-1 text-xs font-medium text-white">Sledi</span>
                </button>
              )}
              <JamBoard
                items={sharedBoardItems}
                librarySongs={songs}
                excludeIds={sharedJamSongIds}
                onAddSong={(song) => addToSharedJam(song, song.title, song.author)}
                onQuickAdd={(title, author) => addToSharedJam(null, title, author)}
                onTogglePlayed={(item) => handleToggleSharedJamPlayed(item.key)}
                onRemove={(item) => handleRemoveSharedJam(item.key)}
                reorder={jamReorder}
                onMove={handleMoveSharedJam}
                onReorderDone={() => setJamReorder(false)}
                // Popularnost (copy_count) samo za lastne skladbe.
                onChordsClick={(song) => {
                  if (song.user_id === LIBRARY_OWNER_ID) handleChordsClick(song);
                }}
                showAddedBy
              />
            </>
          ) : (
            <JamBoard
              items={privateBoardItems}
              librarySongs={songs}
              excludeIds={jamSongIds}
              onAddSong={handleAddToJam}
              onQuickAdd={addJamExtra}
              onTogglePlayed={(board) => {
                const item = jamItems.find((x) => x.key === board.key);
                if (!item) return;
                if (item.kind === "song") handleToggleJamPlayed(item.song);
                else handleToggleJamExtraPlayed(item.extra);
              }}
              onRemove={(board) => {
                const item = jamItems.find((x) => x.key === board.key);
                if (!item) return;
                if (item.kind === "song") handleRemoveFromJam(item.song);
                else handleRemoveJamExtra(item.extra);
              }}
              onChordsClick={handleChordsClick}
              reorder={jamReorder}
              onMove={handleMovePrivateJam}
              onReorderDone={() => setJamReorder(false)}
            />
          )}
          </>
          )}
        </div>
      ) : goalOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />

          {goalPickerOpen ? (
            <div className="space-y-3">
              <input
                autoFocus
                value={goalPickerQuery}
                onChange={(e) => setGoalPickerQuery(e.target.value)}
                placeholder="Išči po naslovu ali avtorju…"
                className="w-full rounded-full border border-amber-500/40 bg-[linear-gradient(115deg,rgba(217,119,6,0.14)_15%,rgba(217,119,6,0.03)_95%)] px-4 py-2 text-sm text-neutral-800 placeholder-neutral-500 transition focus:outline-none dark:border-white/10 dark:text-neutral-200 dark:placeholder-neutral-500"
              />
              {goalPickerQuery.trim() && goalPickerResults.length === 0 && (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">
                  Ni zadetkov.
                </p>
              )}
              <div className="space-y-1.5">
                {goalPickerResults.map((song) => (
                  <button
                    key={song.id}
                    type="button"
                    onClick={() => handleAddToGoal(song)}
                    className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-left text-sm hover:border-amber-500 dark:border-white/[0.08] dark:bg-white/[0.035] dark:hover:border-amber-400"
                  >
                    <span className="font-medium text-neutral-900 dark:text-neutral-100">
                      {song.title}
                    </span>
                    <span className="text-neutral-500 dark:text-neutral-400">
                      {" "}
                      — {song.author}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setGoalPickerOpen(false);
                  setGoalPickerQuery("");
                }}
                className="text-sm text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
              >
                Prekliči
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setGoalPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-[linear-gradient(115deg,rgba(217,119,6,0.14)_15%,rgba(217,119,6,0.03)_95%)] px-4 py-2 text-sm font-medium text-neutral-800 transition hover:bg-[linear-gradient(115deg,rgba(217,119,6,0.24)_15%,rgba(217,119,6,0.06)_95%)] dark:border-white/10 dark:text-neutral-200 dark:bg-none dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                  Dodaj skladbo na seznam
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setGoalQuickAddOpen(true);
                    setGoalQuickAddError(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 transition hover:border-amber-500 hover:text-amber-600 dark:border-white/10 dark:text-neutral-300 dark:hover:border-amber-400 dark:hover:text-amber-400"
                >
                  Skladbe ni
                </button>
              </div>

              {goalQuickAddOpen && (
                <div className="space-y-2 rounded-lg border border-amber-500/40 bg-[linear-gradient(115deg,rgba(217,119,6,0.14)_15%,rgba(217,119,6,0.03)_95%)] p-3 dark:border-white/10">
                  <input
                    autoFocus
                    value={goalQuickAddTitle}
                    onChange={(e) => setGoalQuickAddTitle(e.target.value)}
                    placeholder="Naslov skladbe"
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 placeholder-neutral-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-200 dark:placeholder-neutral-500"
                  />
                  <input
                    value={goalQuickAddAuthor}
                    onChange={(e) => setGoalQuickAddAuthor(e.target.value)}
                    placeholder="Avtor"
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 placeholder-neutral-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-200 dark:placeholder-neutral-500"
                  />
                  {goalQuickAddError && (
                    <p className="text-sm text-red-600 dark:text-red-400">
                      {goalQuickAddError}
                    </p>
                  )}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleAddGoalExtra}
                      className="rounded-full bg-amber-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-amber-500"
                    >
                      Potrdi
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGoalQuickAddOpen(false);
                        setGoalQuickAddTitle("");
                        setGoalQuickAddAuthor("");
                        setGoalQuickAddError(null);
                      }}
                      className="text-sm text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
                    >
                      Prekliči
                    </button>
                  </div>
                </div>
              )}

              {goalItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-neutral-500 dark:text-neutral-400">
                  Seznam je še prazen.
                </p>
              ) : (
                <div className="space-y-3">
                  {goalItems.map((item, i) => (
                    <div
                      key={item.key}
                      data-chords-card
                      className="flex items-center gap-3 rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.035]"
                    >
                      <span
                        className={`w-6 shrink-0 text-right text-lg font-semibold ${
                          item.learned
                            ? "text-neutral-300 dark:text-neutral-700"
                            : "text-neutral-400 dark:text-neutral-600"
                        }`}
                      >
                        {i + 1}
                      </span>
                      <input
                        type="checkbox"
                        checked={item.learned}
                        onChange={() =>
                          item.kind === "song"
                            ? handleToggleGoalLearned(item.song)
                            : handleToggleGoalExtraLearned(item.extra)
                        }
                        className="h-4 w-4 shrink-0 rounded border-neutral-300 text-amber-600 focus:ring-amber-500 dark:border-white/10 dark:bg-white/[0.04]"
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-sm font-medium ${
                            item.learned
                              ? "text-neutral-400 line-through dark:text-neutral-600"
                              : "text-neutral-900 dark:text-neutral-100"
                          }`}
                        >
                          {item.title}
                        </p>
                        <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">
                          {item.author}
                        </p>
                        {/* Klik na vrstico odpre izbiro akordov (ChordsButtons, data-chords-card). */}
                        {item.kind === "song" && <ChordsButtons song={item.song} onChordsClick={handleChordsClick} merged />}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          item.kind === "song"
                            ? handleRemoveFromGoal(item.song)
                            : handleRemoveGoalExtra(item.extra)
                        }
                        aria-label="Odstrani s seznama"
                        title="Odstrani s seznama"
                        className="shrink-0 p-1 text-neutral-400 hover:text-red-600 dark:text-neutral-500 dark:hover:text-red-400"
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="h-4 w-4"
                        >
                          <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : playlistsOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />
          <Playlists
            songs={songs}
            renderSongCard={(song) => (
              <>
                <SongCard
                  song={song}
                  authorImage={authorImages[song.author] ?? null}
                  onEdit={handleEdit}
                  onFilterAuthor={(author) => {
                    setPlaylistsOpen(false);
                    setKnownOpen(false);
                    handleFilterByAuthor(author);
                  }}
                  onAddToJam={handleAddToJam}
                  onAddToSharedJam={handleAddToSharedJam}
                  onChordsClick={handleChordsClick}
                  onReported={handleReported}
                  onSendToReview={handleSendToReview}
                  onToggleFavorite={handleToggleFavorite}
                  onToggleKnown={handleToggleKnown}
                />
                {renderEditForm(song)}
              </>
            )}
          />
        </div>
      ) : allSongsOpen ? (
        <div className="mt-3! space-y-4" data-nav-list="allpage">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />
          <div className="flex items-center gap-2">
            <span className="text-sm text-neutral-500">{allSongsSorted.length} skladb</span>
            <SortMenu value={songSort} onChange={setSongSort} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {allSongsSorted.slice(0, allSongsVisible).map((song) => (
              <div key={song.id}>
                <SongCard
                  song={song}
                  authorImage={authorImages[song.author] ?? null}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  onFilterAuthor={(author) => {
                    setAllSongsOpen(false);
                    handleFilterByAuthor(author);
                  }}
                  onAddToJam={handleAddToJam}
                  onAddToSharedJam={handleAddToSharedJam}
                  onChordsClick={handleChordsClick}
                  onReported={handleReported}
                  onSendToReview={handleSendToReview}
                  onToggleFavorite={handleToggleFavorite}
                  onToggleKnown={handleToggleKnown}
                />
                {renderEditForm(song)}
              </div>
            ))}
          </div>
          {allSongsSorted.length > allSongsVisible && (
            <LoadMoreSentinel key={allSongsVisible} onVisible={() => setAllSongsVisible((n) => n + RESULTS_PAGE)} />
          )}
        </div>
      ) : knownOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />
          {knownSongs.length === 0 ? (
            <p className="text-sm text-neutral-500">
              Seznam je prazen. Skladbo dodaš v meniju kartice (☰) z »Znam«.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {knownSongs.map((song) => (
                <div key={song.id}>
                  <SongCard
                    song={song}
                    authorImage={authorImages[song.author] ?? null}
                    onEdit={handleEdit}
                    onFilterAuthor={(author) => {
                      setKnownOpen(false);
                      handleFilterByAuthor(author);
                    }}
                    onAddToJam={handleAddToJam}
                    onAddToSharedJam={handleAddToSharedJam}
                    onChordsClick={handleChordsClick}
                    onReported={handleReported}
                    onSendToReview={handleSendToReview}
                    onToggleFavorite={handleToggleFavorite}
                    onToggleKnown={handleToggleKnown}
                  />
                  {renderEditForm(song)}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : verifiedOpen ? (
        <div className="mt-3! space-y-6" data-nav-list="verified-page">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />
          {(() => {
            const byDate = (a: Song, b: Song) => (b.verified_player_at ?? "").localeCompare(a.verified_player_at ?? "");
            const vWords = searchWords(verifiedQuery);
            const shown = verifiedSongs.filter((x) => matchesSearch(vWords, x.title, x.author));
            const mine = shown.filter((x) => x.user_id === LIBRARY_OWNER_ID).sort(byDate);
            const others = shown.filter((x) => x.user_id !== LIBRARY_OWNER_ID).sort(byDate);
            const groups = [
              { title: "Skladbe", list: mine, own: true },
              { title: "Skladbe drugih", list: others, own: false },
            ];
            return groups.map((g) =>
              g.list.length === 0 && !g.own ? null : (
                <section key={g.title}>
                  <h2 className="mb-3 flex items-baseline gap-2 text-lg font-semibold text-neutral-800 dark:font-light dark:text-white">
                    {g.title}
                    <span className="text-sm font-normal text-neutral-500">{g.list.length}</span>
                  </h2>
                  {g.list.length === 0 ? (
                    <p className="text-sm text-neutral-500">
                      Še ni preverjenih skladb. Skladbo preveriš na strani Pregled in odobritev ali v ⚙ Akordov v aplikaciji (Predvajalnik preverjen).
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      {g.list.map((song) => (
                        <div key={song.id}>
                          {g.own ? (
                            <>
                              <SongCard
                              hideVerifiedBadges
                                song={song}
                                authorImage={authorImages[song.author] ?? null}
                                onEdit={handleEdit}
                                onFilterAuthor={(author) => {
                                  setVerifiedOpen(false);
                                  setAllSongsOpen(false);
                                  handleFilterByAuthor(author);
                                }}
                                onAddToJam={handleAddToJam}
                                onAddToSharedJam={handleAddToSharedJam}
                                onChordsClick={handleChordsClick}
                                onReported={handleReported}
                                onSendToReview={handleSendToReview}
                                onToggleFavorite={handleToggleFavorite}
                                onToggleKnown={handleToggleKnown}
                              />
                              {renderEditForm(song)}
                            </>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ),
            );
          })()}
        </div>
      ) : favArchiveOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />
          <FavoritesArchive
            songs={songs}
            authorImages={authorImages}
            onFilterAuthor={(author) => {
              setFavArchiveOpen(false);
              setVerifiedOpen(false);
              setAllSongsOpen(false);
              handleFilterByAuthor(author);
            }}
            onChordsClick={handleChordsClick}
            onAddToJam={handleAddToJam}
            onAddToSharedJam={handleAddToSharedJam}
          />
        </div>
      ) : queueOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />

          <div role="tablist" className="flex gap-1 overflow-x-auto rounded-full border border-fuchsia-500/30 p-1 text-sm dark:border-white/10">
            {QUEUE_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={queueTab === tab}
                onClick={() => setQueueTab(tab)}
                className={`flex-1 whitespace-nowrap rounded-full px-3 py-1.5 font-medium transition ${
                  queueTab === tab
                    ? "bg-fuchsia-600 text-white"
                    : "text-neutral-600 hover:bg-fuchsia-500/10 dark:text-neutral-300"
                }`}
              >
                {QUEUE_TAB_LABELS[tab]}
                {tab === "queue" && queuedSongs.length > 0 && ` (${queuedSongs.length})`}
              </button>
            ))}
          </div>

          {queueTab === "reports" ? (
            <ImportReports batches={importBatches} error={importBatchesError} />
          ) : queueTab === "history" ? (
            <ImportHistory
              batches={importBatches}
              songs={songs}
              error={importBatchesError}
              onEditSong={(s) => (editing?.id === s.id ? closeForm() : handleEdit(s))}
              renderEditForm={renderEditForm}
            />
          ) : (
          <>
          {queuedError && (
            <p className="text-sm text-red-600 dark:text-red-400">{queuedError}</p>
          )}

          {queuedSongs.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              Čakalna vrsta je prazna.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {queuedSongs.map((q) => {
                const adding = queueAddingId === q.id && showForm;
                return (
                  <div
                    key={q.id}
                    className="overflow-hidden rounded-2xl border-2 border-fuchsia-500/50 bg-fuchsia-500/[0.05] shadow-sm dark:border-white/10 dark:bg-white/[0.035]"
                  >
                    <div className="space-y-0.5 px-4 pb-2 pt-3">
                      <p className="truncate text-lg font-medium text-neutral-900 lg:text-base dark:text-neutral-100">
                        {q.title}
                      </p>
                      <p className="truncate text-sm text-neutral-500 dark:text-neutral-400">
                        {q.author}
                      </p>
                      <p className="text-xs text-neutral-400 dark:text-neutral-500">
                        Dodano {new Date(q.added_at).toLocaleDateString("sl-SI")}
                      </p>
                    </div>

                    <div className="border-t border-dashed border-fuchsia-500/40 px-3 pb-3 pt-2.5 dark:border-white/10">
                      {confirmRemoveQueuedId === q.id ? (
                        <div className="space-y-1.5 rounded-lg border border-red-500/40 bg-red-500/5 p-2">
                          <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                            Odstranim skladbo iz čakalne vrste?
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveQueuedId(null);
                                handleRemoveQueued(q.id);
                              }}
                              className="flex-1 rounded-lg bg-red-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                            >
                              Da, odstrani
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveQueuedId(null)}
                              className="flex-1 rounded-lg border border-neutral-300 px-2 py-1.5 text-xs text-neutral-600 hover:border-neutral-400 dark:border-white/10 dark:text-neutral-300"
                            >
                              Ne
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              adding ? closeForm() : handleAddQueuedToLibrary(q)
                            }
                            className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                          >
                            {adding ? "Zapri obrazec" : "Dodaj v knjižnico"}
                          </button>
                          <a
                            href={`https://www.google.com/search?q=${encodeURIComponent(
                              `${q.author} ${q.title} Chords`,
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex-1 rounded-lg border border-sky-500/50 px-2 py-1.5 text-center text-xs font-medium text-sky-600 hover:bg-sky-500/10 dark:text-sky-400"
                          >
                            Spletno iskanje
                          </a>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveQueuedId(q.id)}
                            aria-label="Odstrani iz čakalne vrste"
                            title="Odstrani iz čakalne vrste"
                            className="rounded-lg border border-neutral-300 px-2 py-1.5 text-neutral-500 hover:border-red-500 hover:text-red-600 dark:border-white/10 dark:text-neutral-400 dark:hover:text-red-400"
                          >
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={1.8}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className="h-[14px] w-[14px]"
                            >
                              <path d="M18 6 6 18M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>

                    {adding && (
                      <div id="song-form" className="border-t border-dashed border-fuchsia-500/40 px-2 pb-2 pt-2 dark:border-white/10">
                        <SongForm
                          key={`queue:${q.id}`}
                          initial={null}
                          prefill={prefillDraft}
                          knownMoods={knownMoods}
                          knownOrigins={knownOrigins}
                          authorImages={authorImages}
                          onSetAuthorImage={handleSetAuthorImage}
                          onSaved={handleSaved}
                          onClose={closeForm}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </>
          )}
        </div>
      ) : reviewOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />

          {reviewError && (
            <p className="text-sm text-red-600 dark:text-red-400">{reviewError}</p>
          )}

          {reviewSongs.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              Ni skladb za pregled. Nove skladbe iz čakalne vrste se pokažejo tukaj, ko jih obdela Claude.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-neutral-500 dark:text-neutral-400">
                  Preglej akorde vsake skladbe in jo odobri — šele potem je med vsemi skladbami.
                  Popravke narediš v meniju kartice (Uredi), napačno skladbo izbrišeš.
                </p>
                {reviewSongs.length > 1 && (
                  <button
                    type="button"
                    disabled={approvingIds.size > 0 || !reviewSongs.some(reviewReady)}
                    title="Odobri vse skladbe, ki imajo preverjene akorde in predvajalnik"
                    onClick={() => {
                      const ready = reviewSongs.filter(reviewReady);
                      if (window.confirm(`Odobrim ${ready.length} preverjenih skladb?`)) handleApprove(ready);
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-teal-500/60 px-4 py-2 text-sm font-medium text-teal-700 transition hover:bg-teal-500/10 disabled:opacity-50 dark:text-teal-400"
                  >
                    Odobri vse preverjene ({reviewSongs.filter(reviewReady).length}/{reviewSongs.length})
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {reviewSongs.filter((s) => matchesSearch(searchWords(reviewQuery), s.title, s.author)).map((song) => (
                  <div
                    key={song.id}
                    className="overflow-hidden rounded-2xl border-2 border-teal-500/60 bg-teal-500/[0.06] shadow-sm dark:border-white/10 dark:bg-white/[0.035]"
                  >
                    {/* Glava: klik razpre/pospravi nastavitve pod kartico. */}
                    <button
                      type="button"
                      onClick={() => toggleReviewExpanded(song.id)}
                      aria-expanded={reviewExpanded.has(song.id)}
                      title={reviewExpanded.has(song.id) ? "Pospravi nastavitve" : "Pokaži nastavitve"}
                      className="flex w-full items-center gap-1.5 bg-teal-500/15 px-3 py-1.5 text-left text-xs font-semibold text-teal-800 transition hover:bg-teal-500/25 dark:bg-teal-400/15 dark:text-teal-300 dark:hover:bg-teal-400/25"
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="h-[13px] w-[13px] shrink-0"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 7v5l3.5 2" />
                      </svg>
                      Čaka na odobritev
                      {/* Stanje preverjanja tudi, ko so nastavitve pospravljene. */}
                      <span className="ml-1 font-medium text-teal-700/80 dark:text-teal-300/80">
                        {reviewReady(song)
                          ? "· pripravljena"
                          : `· ${[song.verified_chords_at ? "✓ akordi" : null, song.verified_player_at ? "✓ predvajalnik" : null].filter(Boolean).join(", ") || "ni preverjena"}`}
                      </span>
                      {/* Značka E: lahka skladba za spedenaj (songs.easy). */}
                      {song.easy && (
                        <span
                          title="Lahka skladba (brez dolgega intra, solov in premorov)"
                          className="ml-auto flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-teal-600 text-[10px] font-bold leading-none text-white dark:bg-teal-400 dark:text-neutral-900"
                        >
                          E
                        </span>
                      )}
                      <span className={`${song.easy ? "" : "ml-auto "}font-medium text-teal-700/80 dark:text-teal-300/80`}>
                        {new Date(song.created_at).toLocaleDateString("sl-SI")}
                      </span>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`h-3.5 w-3.5 shrink-0 transition ${reviewExpanded.has(song.id) ? "rotate-180" : ""}`}
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                    <div className="p-2">
                      <SongCard
                        song={song}
                        authorImage={authorImages[song.author] ?? null}
                        onEdit={handleEdit}
                        onDelete={handleDelete}
                      />
                      {renderEditForm(song)}
                    </div>
                    {reviewExpanded.has(song.id) && (
                    <>
                    {/* Mreža enako velikih gumbov: urejanje in vrnitev,
                        preverjanje, Odobri čez vso širino. */}
                    <div className="space-y-2 border-t border-dashed border-teal-500/50 px-3 pb-3 pt-2 dark:border-white/10">
                      {!song.chords_text && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">brez akordov v aplikaciji</p>
                      )}
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => setChordsEditSong(song)}
                          title="Napredni urejevalnik besedila z akordi in tablatur"
                          className={`${REVIEW_BTN} border border-orange-400/60 text-orange-700 hover:bg-orange-400/10 dark:text-orange-300`}
                        >
                          Uredi besedilo
                        </button>
                        <button
                          type="button"
                          disabled={approvingIds.has(song.id)}
                          title="Vrne skladbo med Komade brez odobritve; oznake preverjanja ostanejo, kot so"
                          onClick={() => {
                            if (window.confirm(`Vrnem "${song.title}" med Komade brez odobritve?`)) handleApprove([song], "return");
                          }}
                          className={`${REVIEW_BTN} border border-neutral-400/60 text-neutral-700 hover:bg-neutral-500/10 dark:text-neutral-300`}
                        >
                          {approvingIds.get(song.id) === "return" ? "Vračam…" : "Vrni brez odobritve"}
                        </button>
                        <hr className="col-span-2 my-0.5 border-t border-teal-500/30 dark:border-white/10" />
                        {/* Oboje mora biti potrjeno, preden se skladba lahko odobri. */}
                        <button
                          type="button"
                          aria-pressed={!!song.verified_chords_at}
                          title={song.verified_chords_at ? "Klik razveljavi oznako" : "Označi, da so akordi pregledani"}
                          onClick={() => handleVerify(song, "verified_chords_at", song.verified_chords_at ? null : new Date().toISOString())}
                          className={`${REVIEW_BTN} border ${
                            song.verified_chords_at
                              ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "border-neutral-400/60 text-neutral-600 hover:border-emerald-500/70 dark:text-neutral-300"
                          }`}
                        >
                          {song.verified_chords_at ? "✓ Akordi" : "Akordi?"}
                        </button>
                        <button
                          type="button"
                          aria-pressed={!!song.verified_player_at}
                          disabled={!song.chords_text}
                          title={
                            song.verified_player_at
                              ? "Klik razveljavi oznako"
                              : "Označi, da Smart play pri tej skladbi dela dobro (časi in posnetek se zaklenejo ob naslednjem predvajanju)"
                          }
                          onClick={() => {
                            if (song.verified_player_at) {
                              if (window.confirm("Razveljavim oznako \"Predvajalnik preverjen\"?")) handleVerify(song, "verified_player_at", null);
                              return;
                            }
                            // Samo oznaka; čase in posnetek pregledovalnik zamrzne ob
                            // naslednjem predvajanju (ChordsViewer, samodejna zamrznitev).
                            handleVerify(song, "verified_player_at", new Date().toISOString());
                          }}
                          className={`${REVIEW_BTN} border ${
                            song.verified_player_at
                              ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "border-neutral-400/60 text-neutral-600 hover:border-emerald-500/70 dark:text-neutral-300"
                          }`}
                        >
                          {song.verified_player_at ? "✓ Predvajalnik" : "Predvajalnik?"}
                        </button>
                        <button
                          type="button"
                          disabled={approvingIds.has(song.id) || !reviewReady(song)}
                          title={reviewReady(song) ? "Odobri" : "Najprej potrdi: akordi in predvajalnik"}
                          onClick={() => handleApprove([song])}
                          className={`${REVIEW_BTN} col-span-2 bg-teal-600 font-semibold text-white hover:bg-teal-700`}
                        >
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2.2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-4 w-4 shrink-0"
                          >
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                          {approvingIds.get(song.id) === "approve"
                            ? "Odobravam…"
                            : reviewReady(song)
                              ? "Odobri"
                              : "Odobri (najprej potrdi oboje)"}
                        </button>
                      </div>
                    </div>
                    </>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : fixOpen ? (
        <div className="mt-3! space-y-4">
          <hr className="border-t border-neutral-200 dark:border-white/[0.08]" />

          {reportsError && (
            <p className="text-sm text-red-600 dark:text-red-400">
              {reportsError}
            </p>
          )}

          {fixItems.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              Ni prijavljenih napak — vse skladbe so v redu.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {fixItems.map(({ song, songReports }) => (
                // En "issue": kartica skladbe + prijave + urejanje v enem
                // rumeno obrobljenem okvirju, da je jasno, kaj sodi skupaj.
                <div
                  key={song.id}
                  className="overflow-hidden rounded-2xl border-2 border-yellow-500/60 bg-yellow-500/[0.06] shadow-sm dark:border-white/10 dark:bg-white/[0.035]"
                >
                  <div className="flex items-center gap-1.5 bg-yellow-500/15 px-3 py-1.5 text-xs font-semibold text-yellow-800 dark:bg-yellow-400/15 dark:text-yellow-300">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-[13px] w-[13px] shrink-0"
                    >
                      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
                    </svg>
                    Za popravilo
                    <span className="ml-auto font-medium text-yellow-700/80 dark:text-yellow-300/80">
                      {songReports.length === 1
                        ? "1 prijava"
                        : songReports.length === 2
                          ? "2 prijavi"
                          : songReports.length <= 4
                            ? `${songReports.length} prijave`
                            : `${songReports.length} prijav`}
                    </span>
                  </div>
                  <div className="p-2">
                    <SongCard
                      song={song}
                      authorImage={authorImages[song.author] ?? null}
                      onEdit={handleEdit}
                      onDelete={handleDelete}
                      onAddToJam={handleAddToJam}
                      onAddToSharedJam={handleAddToSharedJam}
                      onChordsClick={handleChordsClick}
                      onReported={handleReported}
                      onSendToReview={handleSendToReview}
                      onToggleFavorite={handleToggleFavorite}
                      onToggleKnown={handleToggleKnown}
                    />
                  </div>
                  <div className="relative space-y-2 border-t border-dashed border-yellow-500/50 px-3 pb-3 pt-2.5 text-sm dark:border-white/10">
                    <ul className="space-y-1.5">
                      {songReports.map((r) => (
                        <li key={r.id} className="flex items-start gap-1.5">
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="mt-0.5 h-[14px] w-[14px] shrink-0 text-yellow-500 dark:text-yellow-400"
                          >
                            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
                            <path d="M12 9v4M12 17h.01" />
                          </svg>
                          {noteEditId === r.id ? (
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <textarea
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                rows={3}
                                autoFocus
                                placeholder="Kaj je narobe?"
                                className="w-full resize-none rounded-lg border border-neutral-300 bg-white/80 px-2 py-1.5 text-sm text-neutral-800 outline-none focus:border-yellow-500 dark:border-white/10 dark:bg-neutral-900/80 dark:text-neutral-100"
                              />
                              <div className="flex gap-1.5 text-xs">
                                <button
                                  type="button"
                                  onClick={() => handleSaveReportNote(r)}
                                  disabled={noteSaving}
                                  className="flex-1 rounded-lg bg-yellow-500 px-2 py-1 font-medium text-neutral-900 hover:bg-yellow-400 disabled:opacity-50"
                                >
                                  {noteSaving ? "Shranjujem…" : "Shrani"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setNoteEditId(null)}
                                  disabled={noteSaving}
                                  className="flex-1 rounded-lg border border-neutral-300 px-2 py-1 text-neutral-600 hover:border-neutral-400 disabled:opacity-50 dark:border-white/10 dark:text-neutral-300"
                                >
                                  Prekliči
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="min-w-0 flex-1">
                                <p className="whitespace-pre-wrap break-words text-neutral-800 dark:text-neutral-200">
                                  {r.note || (
                                    <span className="italic text-neutral-400 dark:text-neutral-500">
                                      Brez opisa.
                                    </span>
                                  )}
                                </p>
                                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                                  {new Date(r.reported_at).toLocaleDateString(
                                    "sl-SI",
                                  )}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setNoteEditId(r.id);
                                  setNoteDraft(r.note ?? "");
                                }}
                                aria-label="Uredi opis napake"
                                title="Uredi opis napake"
                                className="shrink-0 rounded-md p-1 text-neutral-500 hover:bg-yellow-500/15 hover:text-yellow-700 dark:text-neutral-400 dark:hover:text-yellow-300"
                              >
                                <svg
                                  aria-hidden="true"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth={1.8}
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  className="h-[14px] w-[14px]"
                                >
                                  <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
                                  <path d="m15 5 4 4" />
                                </svg>
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {confirmResolveId === song.id ? (
                      // Dvostopenjska potrditev — "Popravljeno" izbriše vse
                      // prijave te skladbe, zato še enkrat vprašamo.
                      <div className="space-y-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-2">
                        <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                          Je bila skladba res popravljena?
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmResolveId(null);
                              handleResolveReports(songReports);
                            }}
                            className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                          >
                            Da, popravljena
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmResolveId(null)}
                            className="flex-1 rounded-lg border border-neutral-300 px-2 py-1.5 text-xs text-neutral-600 hover:border-neutral-400 dark:border-white/10 dark:text-neutral-300"
                          >
                            Ne še
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            editing?.id === song.id
                              ? closeForm()
                              : handleEdit(song)
                          }
                          className="rounded-lg border border-sky-500/50 px-2 py-1.5 text-xs font-medium text-sky-600 hover:bg-sky-500/10 dark:text-sky-400"
                        >
                          {editing?.id === song.id ? "Zapri urejanje" : "Uredi"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmResolveId(song.id)}
                          className="rounded-lg bg-emerald-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                        >
                          ✓ Popravljeno
                        </button>
                        <button
                          type="button"
                          onClick={() => setChordsEditSong(song)}
                          title="Napredni urejevalnik besedila z akordi in tablatur"
                          className="rounded-lg border border-orange-400/60 px-2 py-1.5 text-xs font-medium text-orange-700 hover:bg-orange-400/10 dark:text-orange-300"
                        >
                          Uredi besedilo
                        </button>
                      </div>
                    )}
                  </div>
                  {editing?.id === song.id && (
                    <div className="border-t border-dashed border-yellow-500/50 px-2 pb-2 dark:border-white/10">
                      {renderEditForm(song)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {!isSupabaseConfigured && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
              Supabase še ni nastavljen. Kopiraj{" "}
              <code className="rounded bg-neutral-200 px-1 dark:bg-neutral-800">
                .env.local.example
              </code>{" "}
              v{" "}
              <code className="rounded bg-neutral-200 px-1 dark:bg-neutral-800">
                .env.local
              </code>
              , vnesi URL in anon ključ svojega Supabase projekta ter poženi{" "}
              <code className="rounded bg-neutral-200 px-1 dark:bg-neutral-800">
                supabase/schema.sql
              </code>{" "}
              v SQL Editorju, nato ponovno zaženi{" "}
              <code className="rounded bg-neutral-200 px-1 dark:bg-neutral-800">
                npm run dev
              </code>
              .
            </div>
          )}

          {partialOpen && partialDimension && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-4 lg:p-5 dark:rounded-[26px] dark:border-white/[0.08] dark:bg-white/[0.035]">
              <div className="mb-4 flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-sm text-neutral-500 dark:text-neutral-400">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-lime-400" />
                  <span className="truncate">
                    Delno naključno · <span className="text-neutral-900 dark:text-white">{PARTIAL_LABELS[partialDimension]}</span>
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => setPartialOpen(false)}
                  aria-label="Zapri"
                  title="Zapri"
                  className="-m-1.5 shrink-0 rounded-full p-1.5 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {partialDimension === "author" ? (
                // Lasten spustni seznam avtorjev (datalist se ob kliku v polje ne odpre):
                // odpre se ob fokusu, filtrira po vpisanih besedah (poljuben vrstni red).
                <div className="relative">
                  <input
                    value={partialValue}
                    onChange={(e) => {
                      setPartialValue(e.target.value);
                      setPartialError(null);
                      setPartialAuthorOpen(true);
                    }}
                    onFocus={() => setPartialAuthorOpen(true)}
                    onClick={() => setPartialAuthorOpen(true)}
                    onBlur={() => setPartialAuthorOpen(false)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        setPartialAuthorOpen(false);
                        handlePartialConfirm();
                      } else if (e.key === "Escape") setPartialAuthorOpen(false);
                    }}
                    placeholder="npr. Oasis"
                    enterKeyHint="go"
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={partialAuthorOpen}
                    aria-controls="komadi-authors-list"
                    className="w-full rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-800 transition placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none dark:border-white/10 dark:bg-white/[0.05] dark:text-neutral-200 dark:focus:border-white/20 dark:focus:bg-white/[0.1]"
                  />
                  {partialAuthorOpen && (() => {
                    const words = partialValue.toLowerCase().split(/\s+/).filter(Boolean);
                    const matches = usedAuthors.filter((a) => {
                      const low = a.toLowerCase();
                      return words.every((w) => low.includes(w));
                    });
                    if (matches.length === 0 || (matches.length === 1 && matches[0] === partialValue)) return null;
                    return (
                      <ul
                        id="komadi-authors-list"
                        role="listbox"
                        className="absolute inset-x-0 top-full z-20 mt-1.5 max-h-64 overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-1 shadow-lg dark:border-white/[0.08] dark:bg-neutral-900"
                      >
                        {matches.map((a) => (
                          <li key={a} role="option" aria-selected={a === partialValue}>
                            <button
                              type="button"
                              // Brez tega bi polje izgubilo fokus (in zaprlo seznam) pred klikom.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setPartialValue(a);
                                setPartialError(null);
                                setPartialAuthorOpen(false);
                              }}
                              className={`block w-full truncate rounded-xl px-3 py-2 text-left text-sm transition hover:bg-neutral-100 dark:hover:bg-white/[0.06] ${
                                a === partialValue ? "text-neutral-900 dark:text-white" : "text-neutral-600 dark:text-neutral-300"
                              }`}
                            >
                              {a}
                            </button>
                          </li>
                        ))}
                      </ul>
                    );
                  })()}
                </div>
              ) : (
                // Vrednosti kot tabletke (namesto spustnega seznama), izbrana poudarjena.
                <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
                  {(partialDimension === "genre"
                    ? usedGenres
                    : partialDimension === "era"
                      ? usedEras
                      : partialDimension === "origin"
                        ? usedOrigins
                        : usedMoods
                  ).map((v) => {
                    const on = partialValue === v;
                    return (
                      <button
                        key={v}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setPartialValue(on ? "" : v);
                          setPartialError(null);
                        }}
                        className={`rounded-full border px-3 py-1.5 text-sm transition ${
                          on
                            ? "border-neutral-900 bg-neutral-900 text-white dark:border-white/20 dark:bg-white/[0.14] dark:text-white"
                            : "border-neutral-200 text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                        }`}
                      >
                        {v}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="mt-4 flex items-center justify-between gap-3">
                <p className="min-w-0 text-sm text-red-600 dark:text-red-400">{partialError}</p>
                <button
                  type="button"
                  onClick={handlePartialConfirm}
                  className="inline-flex shrink-0 items-center gap-2 rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="m18 14 4 4-4 4" />
                    <path d="m18 2 4 4-4 4" />
                    <path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22" />
                    <path d="M2 6h1.972a4 4 0 0 1 3.6 2.2" />
                    <path d="M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45" />
                  </svg>
                  Izberi naključno
                </button>
              </div>
            </div>
          )}

          {randomPick && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-4 lg:p-5 dark:rounded-[26px] dark:border-white/[0.08] dark:bg-white/[0.035]">
              <div className="mb-4 flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-sm text-neutral-500 dark:text-neutral-400">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${randomPickFromPartial ? "bg-lime-400" : "bg-violet-400"}`} />
                  <span className="truncate">{randomPickFromPartial ? "Delno naključno izbrana skladba" : "Naključno izbrana skladba"}</span>
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setRandomPick(null);
                    setRandomFive(null);
                  }}
                  aria-label="Zapri"
                  title="Zapri"
                  className="-m-1.5 shrink-0 rounded-full p-1.5 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <SongCard
                song={randomPick}
                authorImage={authorImages[randomPick.author] ?? null}
                onEdit={handleEdit}
                onAddSimilar={handleAddSimilar}
                onFilterAuthor={handleFilterByAuthor}
                onAddToJam={handleAddToJam}
                onAddToSharedJam={handleAddToSharedJam}
                onChordsClick={handleChordsClick}
                onReported={handleReported}
                onSendToReview={handleSendToReview}
                onToggleFavorite={handleToggleFavorite}
                onToggleKnown={handleToggleKnown}
                highlighted
                highlightTone={randomPickFromPartial ? "lime" : "violet"}
              />
              {renderEditForm(randomPick)}
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={pickRandomFive}
                  aria-label="Prikaži 5 naključnih skladb"
                  title="Prikaži 5 naključnih skladb"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-neutral-200 px-4 py-2 text-sm text-neutral-600 transition hover:bg-neutral-100 dark:border-white/[0.08] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <rect width="7" height="7" x="3" y="3" rx="1.5" />
                    <rect width="7" height="7" x="14" y="3" rx="1.5" />
                    <rect width="7" height="7" x="3" y="14" rx="1.5" />
                    <rect width="7" height="7" x="14" y="14" rx="1.5" />
                  </svg>
                  5 naključnih
                </button>
                <button
                  type="button"
                  onClick={handlePickAnother}
                  className="inline-flex shrink-0 items-center gap-2 rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                    <path d="M16 8h.01" />
                    <path d="M8 8h.01" />
                    <path d="M8 16h.01" />
                    <path d="M16 16h.01" />
                    <path d="M12 12h.01" />
                  </svg>
                  Izberi drugo
                </button>
              </div>

              {randomFive && (
                <div className="mt-4 border-t border-neutral-200 pt-4 dark:border-white/[0.08]">
                  {randomFive.length === 0 ? (
                    <p className="text-sm text-neutral-500">
                      Ni dovolj skladb za prikaz.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {randomFive.map((song) => (
                        <div key={song.id}>
                          <SongCard
                            song={song}
                            authorImage={authorImages[song.author] ?? null}
                            onEdit={handleEdit}
                            onAddSimilar={handleAddSimilar}
                            onFilterAuthor={handleFilterByAuthor}
                            onAddToJam={handleAddToJam}
                            onAddToSharedJam={handleAddToSharedJam}
                            onChordsClick={handleChordsClick}
                            onReported={handleReported}
                            onSendToReview={handleSendToReview}
                            onToggleFavorite={handleToggleFavorite}
                            onToggleKnown={handleToggleKnown}
                          />
                          {randomPick?.id !== song.id && renderEditForm(song)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {addChoiceOpen && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-4 lg:p-5 dark:rounded-[26px] dark:border-white/[0.08] dark:bg-white/[0.035]">
              <div className="mb-4 flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-sm text-neutral-500 dark:text-neutral-400">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                  <span className="truncate">Dodaj skladbo</span>
                </p>
                <button
                  type="button"
                  onClick={() => setAddChoiceOpen(false)}
                  aria-label="Zapri"
                  title="Zapri"
                  className="-m-1.5 shrink-0 rounded-full p-1.5 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-500 dark:hover:bg-white/[0.06] dark:hover:text-neutral-200"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <AddChoiceIcons
                onVoice={() => {
                  setAddChoiceOpen(false);
                  setVoiceAddOpen(true);
                }}
                onQuick={() => {
                  setAddChoiceOpen(false);
                  setQuickAddOpen(true);
                }}
                onPhone={() => {
                  setAddChoiceOpen(false);
                  setEditing(null);
                  setPrefillDraft(null);
                  setShowForm(true);
                }}
              />
            </div>
          )}

          {voiceAddOpen && (
            <VoiceQuickAdd
              onCancel={() => setVoiceAddOpen(false)}
              onAdd={(title, author) => addToQueue(title, author)}
            />
          )}

          {quickAddOpen && (
            <div
              id="quick-add-form"
              className="rounded-xl border border-fuchsia-500/40 bg-white p-5 space-y-3 dark:border-white/10 dark:bg-white/[0.035]"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">Hitro dodaj skladbo</h2>
                <button
                  type="button"
                  onClick={closeQuickAdd}
                  className="text-sm text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
                >
                  Zapri ✕
                </button>
              </div>
              <input
                autoFocus
                value={quickAddAuthor}
                onChange={(e) => setQuickAddAuthor(e.target.value)}
                placeholder="Avtor"
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 placeholder-neutral-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-200 dark:placeholder-neutral-500"
              />
              <input
                value={quickAddTitle}
                onChange={(e) => setQuickAddTitle(e.target.value)}
                placeholder="Naslov skladbe"
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 placeholder-neutral-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-200 dark:placeholder-neutral-500"
              />
              {quickAddError && (
                <p className="text-sm text-red-600 dark:text-red-400">
                  {quickAddError}
                </p>
              )}
              <button
                type="button"
                onClick={handleConfirmQuickAdd}
                disabled={quickAddBusy}
                className="rounded-full bg-fuchsia-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-fuchsia-500 disabled:opacity-50"
              >
                {quickAddBusy ? "Dodajam…" : "Potrdi"}
              </button>
            </div>
          )}

          {showForm && (
            <div id="song-form">
              <SongForm
                key={
                  prefillDraft
                    ? `prefill:${prefillDraft.title}|${prefillDraft.author}`
                    : "new"
                }
                initial={null}
                prefill={prefillDraft}
                knownMoods={knownMoods}
                knownOrigins={knownOrigins}
                authorImages={authorImages}
                onSetAuthorImage={handleSetAuthorImage}
                onSaved={handleSaved}
                onClose={closeForm}
              />
            </div>
          )}

          {!isDesktop && phoneSearchShown && (
            <div className="flex items-center gap-2">{renderSearchBox("relative min-w-0 flex-1")}</div>
          )}

          {/* Pozdrav + kartice: statistika (samo na domači strani brez filtrov) in
              dejanja Naključno / Delno / Novo / Popularno / Filtri (vedno). Telefon:
              med iskanjem se skrijejo, ob zaprtju iskanja se vrnejo; po kliku na avtorja
              so skrite do "Nazaj" (pod iskanjem takoj "Skladbe izvajalca" in zadetki). */}
          <div
            hidden={!isDesktop && !!authorFilter}
            className={`transition-all duration-300 ease-out ${
              // Telefon: skrite tudi po zaprtju tipkovnice, dokler je kaj vpisano — sicer se ob
              // dotiku zadetka (fokus odide) kartice razprejo nad njim in zadetek odskoči navzdol.
              searchFocused || (!isDesktop && filters.search !== "") ? "pointer-events-none mb-0! max-h-0 -translate-y-2 overflow-hidden opacity-0 lg:pointer-events-auto lg:max-h-none lg:translate-y-0 lg:overflow-visible lg:opacity-100" : ""
            }`}
          >
            {showHomeStats && <HomeGreeting firstName={fullNameFor(user).split(" ")[0] ?? ""} songCount={songs.length} />}
            <HomeBento
              showStats={showHomeStats}
              total={songs.length}
              // Isti (skupni) seznam kot Preverjeno špila — ne samo lastne skladbe.
              verified={verifiedSongs.length}
              review={reviewSongs.length}
              playlistCount={playlistCount}
              queueCount={queuedSongs.length}
              onOpenVerified={openVerified}
              onOpenAll={openAllSongs}
              onOpenReview={openReview}
              onOpenQueue={openQueue}
              knownSongs={knownSongs}
              onOpenKnown={openKnown}
              ownSongCount={ownSongCount}
              onOpenWriter={() => setWriterOpen(true)}
              onOpenPlaylists={() => handleMainNav("playlists")}
              onRandom={pickRandom}
              onPartial={handlePartialStart}
              newestActive={activeView === "newest"}
              popularActive={activeView === "popular"}
              onToggleNewest={() => setActiveView((v) => (v === "newest" ? "list" : "newest"))}
              onTogglePopular={() => setActiveView((v) => (v === "popular" ? "list" : "popular"))}
              filtersOpen={filtersOpen}
              activeFilterCount={activeFilterCount}
              onToggleFilters={() => setFiltersOpen((v) => !v)}
              onOpenTuner={() => setTunerOpen(true)}
              onOpenScales={() => setScalesOpen(true)}
              disabled={!isSupabaseConfigured}
              hideBelow={!isDesktop && (activeView !== "list" || filtersOpen)}
            />
          </div>
          {tunerOpen && <Tuner onClose={() => setTunerOpen(false)} />}
          {scalesOpen && <Scales onClose={() => setScalesOpen(false)} />}
          {beginnersOpen && <Beginners songs={songs} onClose={() => setBeginnersOpen(false)} />}
          {writerOpen && (
            <SongWriter
              userName={myDisplayName ?? ""}
              onCountChange={setOwnSongCount}
              onClose={() => setWriterOpen(false)}
            />
          )}

          <Filters
            filters={filters}
            onChange={handleFiltersChange}
            moodOptions={usedMoods}
            originOptions={usedOrigins}
          />

          {isSupabaseConfigured &&
            !loading &&
            !loadError &&
            activeView === "list" &&
            !sharedOn &&
            !hasActiveFilters(filters) && (
              <div className={`mt-3! space-y-0 ${searchFocused ? "hidden lg:block" : ""}`}>
                {/* Računalnik: vsebina levo, desni stolpec (Skupni Jam, Za urediti, graf). */}
                <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-6">
                <div className="min-w-0">
                <FavoritesThisMonth
                  songs={songs}
                  othersSongs={othersFavorites}
                  ownerNames={ownerNames}
                  authorImages={authorImages}
                  onFilterAuthor={handleFilterByAuthor}
                  onChordsClick={handleChordsClick}
                  onAddToJam={handleAddToJam}
                  onAddToSharedJam={handleAddToSharedJam}
                />
                <div data-nav-list="verified">
                <VerifiedSongs
                  songs={verifiedSongs}
                  isOwn={() => true}
                  authorImages={authorImages}
                  onFilterAuthor={handleFilterByAuthor}
                  onChordsClick={handleChordsClick}
                  onAddToJam={handleAddToJam}
                  onAddToSharedJam={handleAddToSharedJam}
                />
                </div>
                <HomeHighlights
                  eras={eraHighlights}
                  genres={genreHighlights}
                  onSelectEra={handleHighlightEra}
                  onSelectGenre={handleHighlightGenre}
                  only="eras"
                />
                <div className="mt-3">
                  <FeaturedArtists
                    items={featuredArtists}
                    onFilterAuthor={handleFilterByAuthor}
                    onChordsClick={handleChordsClick}
                  />
                </div>
                <HighlightRow
                  title="Avtorji"
                  items={authorHighlights}
                  onSelect={handleFilterByAuthor}
                  images={authorImages}
                  accentForLabel={authorAccentHex}
                  variant="stat"
                  labelClassName="line-clamp-2! break-words text-base leading-tight! lg:text-lg"
                />
                {/* Žanri pod Avtorji (odločitev uporabnika). */}
                <div className="mt-3">
                  <HomeHighlights
                    eras={eraHighlights}
                    genres={genreHighlights}
                    onSelectEra={handleHighlightEra}
                    onSelectGenre={handleHighlightGenre}
                    only="genres"
                  />
                </div>
                </div>
                <HomeAside
                  className="hidden lg:block"
                  jamItems={sharedJamItems}
                  reviewCount={reviewSongs.length}
                  reportCount={reportedSongIds.size}
                  songs={verifiedSongs}
                  knownSongs={knownSongs}
                  onOpenKnown={openKnown}
                  onOpenJam={openSharedJam}
                  onOpenReview={openReview}
                  onOpenFix={() => openFix()}
                />
                </div>
              </div>
            )}

          {authorFilter && (
            <div className="mt-3! rounded-xl border border-neutral-200 bg-white px-4 py-2.5 text-sm dark:border-white/[0.08] dark:bg-white/[0.035]">
              <span className="text-neutral-700 dark:text-neutral-300">
                Skladbe izvajalca:{" "}
                <span className="text-base font-semibold text-emerald-600 dark:text-emerald-400">
                  &quot;{authorFilter}&quot;
                </span>
              </span>
            </div>
          )}

          {/* Telefon: med iskanjem (polje v fokusu) je stran prazna — domači razdelki
              zgoraj se skrijejo, seznam pa se pokaže šele, ko je kaj vpisano (rezultati). */}
          <section
            data-view-section
            className={`mt-3! space-y-4 ${searchFocused && filters.search === "" ? "hidden lg:block" : ""}`}
          >
            {loading && (
              <p className="text-sm text-neutral-500">Nalagam skladbe…</p>
            )}
            {loadError && (
              <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-600 dark:border-red-800 dark:bg-red-950/50 dark:text-red-400">
                Napaka pri nalaganju: {loadError}
              </p>
            )}

            {!loading &&
              !loadError &&
              activeView === "newest" &&
              (newestFirst.length === 0 ? (
                <p className="text-sm text-neutral-500">
                  Baza je še prazna — dodaj prvo skladbo.
                </p>
              ) : (
                <div className="space-y-6">
                  <div>
                    <h3 className="mb-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                      Nedavno dodano
                    </h3>
                    <div className="grid grid-cols-2 gap-3">
                      {recentTop.map((song) => (
                        <CompactCard
                          key={song.id}
                          song={song}
                          onChordsClick={handleChordsClick}
                        />
                      ))}
                    </div>
                  </div>

                  {newByAuthor.length > 0 && (
                    <RecentGroupSection
                      title="Novo po avtorjih"
                      groups={newByAuthor}
                      onChordsClick={handleChordsClick}
                      accentOffset={0}
                    />
                  )}
                  {newByEra.length > 0 && (
                    <RecentGroupSection
                      title="Novo po obdobju"
                      groups={newByEra}
                      onChordsClick={handleChordsClick}
                      formatLabel={formatEraLabel}
                      accentOffset={3}
                    />
                  )}
                  {newByMood.length > 0 && (
                    <RecentGroupSection
                      title="Novo po razpoloženju"
                      groups={newByMood}
                      onChordsClick={handleChordsClick}
                      accentOffset={5}
                    />
                  )}
                </div>
              ))}

            {!loading &&
              !loadError &&
              activeView === "popular" &&
              (mostPopular.length === 0 ? (
                <p className="text-sm text-neutral-500">
                  Baza je še prazna — dodaj prvo skladbo.
                </p>
              ) : (
                <div className="space-y-5">
                  <div>
                    <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-rose-600 dark:font-normal dark:text-rose-400">
                      <FlameIcon className="h-4 w-4" />
                      Top 5
                    </p>
                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      {mostPopular.slice(0, 5).map((song, i) => (
                        <CompactRow
                          key={song.id}
                          song={song}
                          rank={i + 1}
                          onChordsClick={handleChordsClick}
                          highlighted
                        />
                      ))}
                    </div>
                  </div>
                  {mostPopular.length > 5 && (
                    <div>
                      <p className="mb-2 text-sm font-semibold text-neutral-500 dark:font-normal">Ostale</p>
                      <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                        {mostPopular.slice(5).map((song, i) => (
                          <CompactRow
                            key={song.id}
                            song={song}
                            rank={i + 6}
                            onChordsClick={handleChordsClick}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

            {!loading && !loadError && activeView === "list" && (
              <>
                <div ref={listHeadingRef} className="flex scroll-mt-4 items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    {/* Brez filtra je naslov (in prazen prostor desno do puščice) zložljiv —
                        isti vzorec kot ostali razdelki domače strani; z filtrom je desno "Nazaj". */}
                    <h2 className="text-lg font-semibold text-neutral-800 dark:font-light dark:text-white">
                      {sharedOn || hasActiveFilters(filters) || authorFilter ? (
                        sharedOn ? "Skupno" : songsHeading
                      ) : (
                        <button
                          type="button"
                          onClick={() => setStoredSongsVisible(songsVisible ? "0" : "1")}
                          aria-expanded={songsVisible}
                          className="text-left"
                        >
                          {songsHeading}
                        </button>
                      )}
                    </h2>
                    {/* Razvrščanje ("Filter") samo, ko je seznam odprt. */}
                    {(sharedOn || songsVisible || hasActiveFilters(filters) || authorFilter) && (
                      <SortMenu value={songSort} onChange={setSongSort} />
                    )}
                    {/* "Pojdi na dno": samo z odprtim seznamom (telefon in računalnik);
                        med iskanjem (vpisano besedilo) ga ni. */}
                    {filters.search === "" && (
                    <button
                      type="button"
                      onClick={scrollToListBottom}
                      className={`shrink-0 items-center gap-1 rounded-full border border-neutral-400/40 bg-white/70 px-2 py-1 text-xs font-medium leading-none text-neutral-600 transition hover:border-neutral-500 hover:text-neutral-800 dark:border-neutral-500/40 dark:bg-neutral-900/70 dark:text-neutral-300 dark:hover:text-white ${
                        sharedOn || songsVisible || hasActiveFilters(filters) || authorFilter ? "inline-flex" : "hidden"
                      }`}
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="h-[13px] w-[13px] shrink-0"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                      Pojdi na dno
                    </button>
                    )}
                  </div>
                  {sharedOn || hasActiveFilters(filters) || authorFilter ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (sharedOn) closeShared();
                        handleBackFromFilter();
                      }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-50 dark:border-white/10 dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="h-4 w-4 shrink-0"
                      >
                        <path d="m12 19-7-7 7-7" />
                        <path d="M19 12H5" />
                      </svg>
                      Nazaj
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setStoredSongsVisible(songsVisible ? "0" : "1")}
                      aria-expanded={songsVisible}
                      aria-label={songsVisible ? "Skrij komade" : "Prikaži komade"}
                      title={songsVisible ? "Skrij komade" : "Prikaži komade"}
                      className="flex min-h-9 flex-1 items-center justify-end self-stretch"
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`h-5 w-5 shrink-0 text-neutral-400 transition-transform ${songsVisible ? "" : "-rotate-90"}`}
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                  )}
                </div>

                {sharedOn && (
                  <div className="space-y-2">
                    <p className="text-sm text-neutral-500 dark:text-neutral-400">
                      Skladbe drugih uporabnikov. V meniju kartice jih uvoziš v svojo knjižnico
                      (akordi, povezave in besedilo pridejo zraven).
                    </p>
                    {sharedError && (
                      <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-600 dark:border-red-800 dark:bg-red-950/50 dark:text-red-400">
                        Napaka pri nalaganju: {sharedError}
                      </p>
                    )}
                    {!sharedSongs && !sharedError && (
                      <p className="text-sm text-neutral-500">Nalagam skupne skladbe…</p>
                    )}
                    {(() => {
                      const importable = displaySongs.filter((s) => !inMyLibrary(s));
                      return (
                        importable.length > 0 && (
                          <button
                            type="button"
                            disabled={importBusy}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Uvozim ${importable.length} ${importable.length === 1 ? "skladbo" : "skladb"} v tvojo knjižnico?`,
                                )
                              )
                                handleImportShared(importable);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/50 px-4 py-2 text-sm font-medium text-emerald-700 transition hover:bg-emerald-500/10 disabled:opacity-50 dark:border-white/10 dark:text-emerald-400"
                          >
                            <svg
                              aria-hidden="true"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={1.8}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className="h-4 w-4 shrink-0"
                            >
                              <path d="M12 3v12" />
                              <path d="m7 10 5 5 5-5" />
                              <path d="M5 21h14" />
                            </svg>
                            {importBusy ? "Uvažam…" : `Uvozi vse prikazane (${importable.length})`}
                          </button>
                        )
                      );
                    })()}
                    {importMessage && (
                      <p
                        className={`rounded-lg px-3 py-2 text-sm ${
                          importMessage.error
                            ? "bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400"
                            : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                        }`}
                      >
                        {importMessage.text}
                      </p>
                    )}
                  </div>
                )}

                {(sharedOn || songsVisible || hasActiveFilters(filters)) && (
                  <>
                    {displaySongs.length === 0 && (!sharedOn || sharedSongs) && (
                      <p className="text-sm text-neutral-500">
                        {sharedOn
                          ? sharedSongs?.length
                            ? "Nobena skladba ne ustreza izbranim filtrom."
                            : "Drugi uporabniki še nimajo skladb."
                          : songs.length === 0
                            ? "Tvoja knjižnica je še prazna — dodaj prvo skladbo ali jo uvozi iz \"Skupno\"."
                            : "Nobena skladba ne ustreza izbranim filtrom."}
                      </p>
                    )}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-nav-list="all">
                      {displaySongs.slice(0, visibleResults).map((song) =>
                        sharedOn ? (
                          <SongCard
                            key={song.id}
                            song={song}
                            authorImage={authorImages[song.author] ?? null}
                            onEdit={() => {}}
                            onFilterAuthor={handleFilterByAuthor}
                            onImport={(s) => handleImportShared([s])}
                            inLibrary={inMyLibrary(song)}
                          />
                        ) : (
                        <div key={song.id}>
                          <SongCard
                            song={song}
                            authorImage={authorImages[song.author] ?? null}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                            onAddSimilar={handleAddSimilar}
                            onFilterAuthor={handleFilterByAuthor}
                            onAddToJam={handleAddToJam}
                            onAddToSharedJam={handleAddToSharedJam}
                            onChordsClick={handleChordsClick}
                            onReported={handleReported}
                            onSendToReview={handleSendToReview}
                            onToggleFavorite={handleToggleFavorite}
                            onToggleKnown={handleToggleKnown}
                          />
                          {randomPick?.id !== song.id && renderEditForm(song)}
                        </div>
                        ),
                      )}
                    </div>
                    {displaySongs.length > visibleResults && (
                      <LoadMoreSentinel
                        // Nov opazovalec po vsaki strani: če je konec še vedno blizu zaslona, naloži naslednjo.
                        key={visibleResults}
                        onVisible={() => setResultsPage({ key: filtersKey, count: visibleResults + RESULTS_PAGE })}
                      />
                    )}
                    {/* Konec seznama (vse strani naložene): na sredini "Vrni se na vrh" — do naslova "Obdobja"
                        (domača stran); z iskanjem/filtrom ga ni, takrat do naslova seznama. */}
                    {displaySongs.length > 0 && displaySongs.length <= visibleResults && (
                      <div className="flex justify-center pt-2 pb-4">
                        <button
                          type="button"
                          onClick={() =>
                            (document.querySelector('[data-home-section="Obdobja"]') ?? listHeadingRef.current)?.scrollIntoView({
                              behavior: "smooth",
                              block: "start",
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-100 dark:border-white/10 dark:text-neutral-300 dark:hover:bg-white/[0.08]"
                        >
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-4 w-4 shrink-0"
                          >
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          Vrni se na vrh
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </>
      )}

      {(() => {
        const chordsSong = openChordsId
          ? [...allSongs, ...(sharedSongs ?? []), ...Object.values(sharedJamSongs), ...verifiedAll, ...othersFavorites].find((s) => s.id === openChordsId && s.chords_text)
          : undefined;
        // Gumba naprej/nazaj: seznam, iz katerega je bila skladba odprta (data-nav-list), v istem vrstnem redu.
        const byVerified = (a: Song, b: Song) => (b.verified_player_at ?? "").localeCompare(a.verified_player_at ?? "");
        const navList: Song[] =
          openChordsNav === "verified"
            ? [...verifiedSongs].sort(byVerified)
            : openChordsNav === "verified-page"
              ? (() => {
                  const vWords = searchWords(verifiedQuery);
                  const shown = verifiedSongs.filter((x) => matchesSearch(vWords, x.title, x.author));
                  return [
                    ...shown.filter((x) => x.user_id === LIBRARY_OWNER_ID).sort(byVerified),
                    ...shown.filter((x) => x.user_id !== LIBRARY_OWNER_ID).sort(byVerified),
                  ];
                })()
              : openChordsNav === "all"
                ? displaySongs
                : openChordsNav === "allpage"
                  ? allSongsSorted
                  : [];
        const navSongs = navList.filter((s) => s.chords_text);
        const navIndex = chordsSong ? navSongs.findIndex((s) => s.id === chordsSong.id) : -1;
        const navTo = (k: number) => {
          const next = navSongs[k];
          if (next) openChordsViewer(next.id, openChordsMode === "samspili" ? "samspili" : undefined);
        };
        return chordsSong ? (
          <ChordsViewer
            nav={
              navIndex >= 0 && navSongs.length > 1
                ? {
                    index: navIndex,
                    count: navSongs.length,
                    // v krogu: z zadnje naprej na prvo, s prve nazaj na zadnjo
                    prev: navSongs[(navIndex - 1 + navSongs.length) % navSongs.length],
                    next: navSongs[(navIndex + 1) % navSongs.length],
                    onPrev: () => navTo((navIndex - 1 + navSongs.length) % navSongs.length),
                    onNext: () => navTo((navIndex + 1) % navSongs.length),
                    songs: navSongs,
                    onGo: navTo,
                    label: openChordsNav === "verified" || openChordsNav === "verified-page" ? "Preverjeno špila" : "Vse skladbe",
                  }
                : undefined
            }
            key={chordsSong.id + (openChordsMode ?? "")}
            song={chordsSong}
            onClose={closeChordsViewer}
            shared={viewerShared}
            samSpili={openChordsMode === "samspili"}
            autoRecord={openChordsMode === "record"}
            inFix={reportedSongIds.has(chordsSong.id)}
            onOpenEditor={
              // Lastne skladbe in skladbe skupne delavnice (v pregledu ali s prijavo).
              chordsSong.user_id === LIBRARY_OWNER_ID || chordsSong.review_pending || reportedSongIds.has(chordsSong.id)
                ? (focus) => {
                    setEditorFocus(focus);
                    setEditorFromViewer(true);
                    setChordsEditSong(chordsSong);
                    closeChordsViewer();
                  }
                : undefined
            }
          />
        ) : null;
      })()}
    </div>
  );
}

// Konec prikazanega dela seznama zadetkov: ko pride blizu zaslona, naloži
// naslednjo stran (gumb za primer, da IntersectionObserver ne sproži).
// Preklop Privat Jam | Skupni Jam (glava Jama na računalniku, vrstica pod glavo
// na telefonu) — dva gumba, izbrani je obarvan, vedno je izbran eden.
function JamModeToggle({ shared, onSelect }: { shared: boolean; onSelect: (shared: boolean) => void }) {
  const opt = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-sm font-medium transition ${
      active ? "bg-fuchsia-600 text-white" : "text-neutral-600 hover:text-fuchsia-600 dark:text-neutral-300 dark:hover:text-fuchsia-400"
    }`;
  const icon = (paths: React.ReactNode) => (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0">
      {paths}
    </svg>
  );
  return (
    <div role="group" aria-label="Izbira Jama" className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-fuchsia-500/40 p-0.5">
      <button type="button" onClick={() => onSelect(false)} aria-pressed={!shared} className={opt(!shared)}>
        {icon(
          <>
            <circle cx="12" cy="8" r="4" />
            <path d="M20 21a8 8 0 0 0-16 0" />
          </>,
        )}
        Privat Jam
      </button>
      <button type="button" onClick={() => onSelect(true)} aria-pressed={shared} className={opt(shared)}>
        {icon(
          <>
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </>,
        )}
        Skupni Jam
      </button>
    </div>
  );
}

// Vrstni red seznama skladb (SortMenu): skupen za "Vsi Komadi" in stran "Vse skladbe".
function songComparator(sort: string) {
  const byTitle = (a: Song, b: Song) => a.title.localeCompare(b.title, "sl");
  // "1960s" ni v ERAS, a obstaja v bazi (glej past "Pred 1960"/"1960s"
  // v CLAUDE.md) — uvrsti ga takoj za "Pred 1960"; neznane na konec.
  const eraIndex = (s: Song) => {
    const i = ERAS.indexOf(s.era);
    if (i >= 0) return i;
    return (s.era as string) === "1960s" ? 0.5 : ERAS.length;
  };
  return (a: Song, b: Song) => {
    switch (sort) {
      case "newest":
        return b.created_at.localeCompare(a.created_at);
      case "oldest":
        return a.created_at.localeCompare(b.created_at);
      case "za":
        return byTitle(b, a);
      case "author":
        return a.author.localeCompare(b.author, "sl") || byTitle(a, b);
      case "popular":
        return b.copy_count - a.copy_count || byTitle(a, b);
      case "era-old":
        return eraIndex(a) - eraIndex(b) || byTitle(a, b);
      case "era-new":
        return eraIndex(b) - eraIndex(a) || byTitle(a, b);
      default:
        return byTitle(a, b);
    }
  };
}

function LoadMoreSentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const onVisibleRef = useRef(onVisible);
  useEffect(() => {
    onVisibleRef.current = onVisible;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onVisibleRef.current();
      },
      { rootMargin: "600px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => onVisibleRef.current()}
      className="mx-auto mt-4 block rounded-full border border-neutral-300 px-4 py-1.5 text-sm text-neutral-600 dark:border-white/10 dark:text-neutral-300"
    >
      Pokaži več
    </button>
  );
}

function CompactCard({
  song,
  onChordsClick,
}: {
  song: Song;
  onChordsClick?: (song: Song) => void;
}) {
  return (
    <div data-chords-card className="min-w-0 rounded-xl border border-neutral-200 bg-white p-3 transition hover:-translate-y-0.5 dark:border-white/[0.08] dark:bg-white/[0.035]">
      <p className="truncate font-medium text-neutral-900 dark:text-neutral-100">
        {song.title}
      </p>
      <p className="truncate text-sm text-neutral-500 dark:text-neutral-400">
        {song.author}
      </p>
      <ChordsButtons song={song} onChordsClick={onChordsClick} merged />
    </div>
  );
}

function FlameIcon({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
    </svg>
  );
}

// Pogled Popularno: Top 5 (highlighted) = večja kartica z rožnato obrobo in
// veliko tanko številko mesta; ostale = kompaktna steklena vrstica.
function CompactRow({
  song,
  rank,
  onChordsClick,
  highlighted = false,
}: {
  song: Song;
  rank: number;
  onChordsClick?: (song: Song) => void;
  highlighted?: boolean;
}) {
  return (
    <div
      data-chords-card
      className={`flex min-w-0 items-center gap-3 border transition ${
        highlighted
          ? "rounded-[22px] border-rose-400/60 bg-rose-500/[0.06] px-4 py-3.5 hover:bg-rose-500/10 dark:border-rose-400/40 dark:bg-rose-500/[0.05] dark:hover:bg-rose-500/[0.09]"
          : "rounded-2xl border-neutral-200 bg-white px-3.5 py-2.5 hover:bg-neutral-50 dark:rounded-[20px] dark:border-white/[0.08] dark:bg-white/[0.035] dark:hover:bg-white/[0.06]"
      }`}
    >
      <span
        className={`shrink-0 text-right tabular-nums ${
          highlighted
            ? "w-10 text-3xl font-extralight leading-none text-rose-500 dark:text-rose-400"
            : "w-6 text-sm text-neutral-400 dark:text-neutral-600"
        }`}
      >
        {highlighted ? String(rank).padStart(2, "0") : rank}
      </span>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-neutral-900 dark:text-white ${highlighted ? "text-base font-medium dark:font-normal" : "text-sm font-medium dark:font-normal"}`}>
          {song.title}
        </p>
        <p className="truncate text-sm text-neutral-500 dark:text-neutral-400">{song.author}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <span
          title="Kolikokrat je bila kliknjena povezava Ultimate Guitar, PDF akordi ali Zabrenkaj"
          className={`inline-flex items-center gap-1 text-xs tabular-nums ${
            highlighted ? "text-rose-600 dark:text-rose-300" : "text-neutral-400 dark:text-neutral-500"
          }`}
        >
          <FlameIcon className="h-3.5 w-3.5" />
          {song.copy_count}
        </span>
        <ChordsButtons song={song} onChordsClick={onChordsClick} merged menuAlign="right" />
      </div>
    </div>
  );
}

function RecentGroupSection({
  title,
  groups,
  onChordsClick,
  formatLabel = (label) => label,
  accentOffset = 0,
}: {
  title: string;
  groups: RecentGroup[];
  onChordsClick?: (song: Song) => void;
  formatLabel?: (label: string) => string;
  accentOffset?: number;
}) {
  const titleAccent = ACCENTS[accentOffset % ACCENTS.length];
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold" style={{ color: titleAccent }}>
        {title}
      </h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {groups.map((group, i) => {
          const accent = ACCENTS[(accentOffset + i) % ACCENTS.length];
          return (
            <div
              key={group.label}
              style={{ borderLeftColor: accent, borderLeftWidth: 3 }}
              className="rounded-xl border border-neutral-200 bg-white p-3 dark:border-white/[0.08] dark:bg-white/[0.035]"
            >
              <p
                className="mb-1.5 truncate text-sm font-semibold"
                style={{ color: accent }}
              >
                {formatLabel(group.label)}
              </p>
              <div className="space-y-0.5">
                {group.songs.map((song) => (
                  <RecentGroupSongRow
                    key={song.id}
                    song={song}
                    onChordsClick={onChordsClick}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RecentGroupSongRow({
  song,
  onChordsClick,
}: {
  song: Song;
  onChordsClick?: (song: Song) => void;
}) {
  return (
    <div data-chords-card className="flex w-full flex-col items-start rounded-lg px-1.5 py-1 text-left transition hover:bg-neutral-100 dark:hover:bg-white/[0.05]">
      <span className="w-full truncate text-sm text-neutral-800 dark:text-neutral-200">
        {song.title}
      </span>
      <span className="w-full truncate text-xs text-neutral-500 dark:text-neutral-400">
        {song.author}
      </span>
      <ChordsButtons song={song} onChordsClick={onChordsClick} merged />
    </div>
  );
}

"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { Song } from "@/types/song";

// "Sam Špili" (celozaslonski pogled s 3 vrsticami, ChordsViewer samSpili):
// skladbe v Pregledu in odobritvi (da se tam preveri, ali dela in lepo
// izgleda) in skladbe s preverjenim predvajalnikom — "Odobri" zahteva
// preverjen predvajalnik, zato ga vsaka skladba, ki gre skozi pregled,
// obdrži tudi po odobritvi. Plus prvotne testne skladbe.
const SAM_SPILI_TEST_TITLES = ["ti si mi u krvi", "water witch", "happy xmas (war is over)"];
export const hasSamSpili = (song: Song) =>
  !!song.chords_text &&
  (song.review_pending || !!song.verified_player_at || SAM_SPILI_TEST_TITLES.includes(song.title.trim().toLowerCase()));


// Katera skladba je odprta v "Akordi v aplikaciji" (ChordsViewer.tsx) —
// zapomnjeno v localStorage, da po osvežitvi strani (telefon in računalnik)
// ostane odprta. Odpre jo ChordsButtons.tsx, izriše pa samo Dashboard.tsx (en
// pregledovalnik, tudi če je ista skladba na strani večkrat). Isti dogodek
// "komadi-storage" kot usePersistentBool/usePersistentString.
const KEY = "komadi:chords:open";
// Način odprtja: "samspili" = celozaslonski pogled s 3 vrsticami (ChordsViewer
// prop samSpili), "record" = navaden pregledovalnik s takoj odprtim snemalnikom
// časov ("Posnemi čase" — gumb v naprednem urejevalniku besedila), brez
// vrednosti = navaden pregledovalnik.
const MODE_KEY = "komadi:chords:mode";
// Seznam, iz katerega je bila skladba odprta ("verified", "verified-page",
// "all", "allpage" — atribut data-nav-list okoli kartice): gumba naprej/nazaj
// v pregledovalniku gresta po vrsti po tem seznamu.
const NAV_KEY = "komadi:chords:nav";
const STORE_EVENT = "komadi-storage";

export type ChordsViewerMode = "samspili" | "record";

function write(id: string | null, mode?: ChordsViewerMode, nav?: string | null) {
  try {
    if (id && nav) window.localStorage.setItem(NAV_KEY, nav);
    else if (!id || nav === null) window.localStorage.removeItem(NAV_KEY);
    if (id) window.localStorage.setItem(KEY, id);
    else window.localStorage.removeItem(KEY);
    if (id && mode) window.localStorage.setItem(MODE_KEY, mode);
    else window.localStorage.removeItem(MODE_KEY);
  } catch {}
  window.dispatchEvent(new Event(STORE_EVENT));
}

// nav: seznam (glej NAV_KEY); null ga pobriše, brez vrednosti ostane prejšnji.
export const openChordsViewer = (songId: string, mode?: ChordsViewerMode, nav?: string | null) => write(songId, mode, nav);
export const closeChordsViewer = () => write(null);

// Naprej/nazaj med skladbami (modri gumb v pregledovalniku): pregledovalnik se ob
// tem na novo naloži (key = id skladbe). Ta zastavica pove, da naj novi prevzame
// celozaslonski način prejšnjega in da ga stari ob odstranitvi ne zapre.
let carryFullscreen = false;
export const setCarryFullscreen = (on: boolean) => {
  carryFullscreen = on;
};
export const peekCarryFullscreen = () => carryFullscreen;

// Celozaslonsko + ležeče za "Sam Špili". Klicati neposredno iz uporabnikovega
// klika: requestFullscreen porabi dovoljenje tega klika, zato NE sme biti v
// istem kliku kot zagon YouTuba (ta bi potem ostal utišan/ustavljen).
// Nameščena aplikacija teče že čez cel zaslon (manifest "display": "fullscreen")
// — takrat se celozaslonski način brskalnika ne kliče (in brskalnik ne pokaže
// obvestila "povlecite z vrha …"); v navadnem zavihku ostane kot prej.
export function isAppFullscreen() {
  return typeof window !== "undefined" && window.matchMedia("(display-mode: fullscreen)").matches;
}

// Ali je smiselno klicati requestFullscreen (brskalnik ga podpira in aplikacija ni že čez cel zaslon).
export function canBrowserFullscreen() {
  return typeof document !== "undefined" && document.fullscreenEnabled && !isAppFullscreen();
}

// Zaklene ležeče; deluje le, ko je stran čez cel zaslon (ali nameščena aplikacija) — dotik ni potreben.
export function lockLandscape() {
  (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape").catch(() => {});
}

// Odprtje Sam Špili: na telefonu celozaslonsko + ležeče, na računalniku ne (2026-12-20,
// uporabnikova odločitev) — tam se vklopi z gumbom ⛶ na začetnem zaslonu.
export function enterSamSpiliFullscreen() {
  if (window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches) return;
  enterLandscapeFullscreen();
}

export function enterLandscapeFullscreen() {
  const el = document.documentElement;
  if (isAppFullscreen()) {
    lockLandscape();
    return;
  }
  if (document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen()
    .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
    .catch(() => {});
}

export function useOpenChordsMode(): ChordsViewerMode | null {
  const read = useCallback((): ChordsViewerMode | null => {
    try {
      const mode = window.localStorage.getItem(MODE_KEY);
      return mode === "samspili" || mode === "record" ? mode : null;
    } catch {
      return null;
    }
  }, []);
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener(STORE_EVENT, cb);
    return () => window.removeEventListener(STORE_EVENT, cb);
  }, []);
  return useSyncExternalStore(subscribe, read, () => null);
}

export function useOpenChordsNav(): string | null {
  const read = useCallback(() => {
    try {
      return window.localStorage.getItem(NAV_KEY);
    } catch {
      return null;
    }
  }, []);
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener(STORE_EVENT, cb);
    return () => window.removeEventListener(STORE_EVENT, cb);
  }, []);
  return useSyncExternalStore(subscribe, read, () => null);
}

export function useOpenChordsSongId(): string | null {
  const read = useCallback(() => {
    try {
      return window.localStorage.getItem(KEY);
    } catch {
      return null;
    }
  }, []);
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener(STORE_EVENT, cb);
    return () => window.removeEventListener(STORE_EVENT, cb);
  }, []);
  return useSyncExternalStore(subscribe, read, () => null);
}

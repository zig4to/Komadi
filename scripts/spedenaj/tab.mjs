// Prepis uradne tablature → poravnane vrstice strun za chords_text (.claude/skills/spedenaj/ug-official.md, točka 6).
//   node scripts/spedenaj/tab.mjs rows.json            izpiše tablaturo (vrste ločene s prazno vrstico)
// rows.json: [ ["takt", "takt"], … ] = vrste taktov. Takt = dobe, ločene s presledkom; doba = "struna:znak"
// (1 = e … 6 = E), "+" = hkrati, "*n" = ponovi: "4:2+5:0/7 4:0h7h9 4:7~ 3:0+4:0*2".
import { readFileSync } from "node:fs";

const NAMES = ["e", "B", "G", "D", "A", "E"];
const events = (bar) =>
  bar.trim().split(/\s+/).flatMap((t) => {
    const m = t.match(/^(.*)\*(\d+)$/);
    return m ? Array(+m[2]).fill(m[1]) : [t];
  });

function staff(bars, sep = "-") {
  const out = NAMES.map((n) => `${n}|`);
  for (const bar of bars) {
    out.forEach((_, i) => (out[i] += "-"));
    for (const ev of events(bar)) {
      const cells = Array(6).fill("");
      for (const p of ev.split("+")) {
        const m = p.match(/^([1-6]):(.+)$/);
        if (!m || cells[m[1] - 1]) throw new Error(`napačna doba "${ev}" v taktu "${bar}"`);
        cells[m[1] - 1] = m[2];
      }
      const w = Math.max(...cells.map((c) => c.length));
      cells.forEach((c, i) => (out[i] += c.padEnd(w, "-") + sep));
    }
    out.forEach((_, i) => (out[i] += "|"));
  }
  // Aplikacija vrstico prepozna kot struno šele pri dovolj črticah (isTabStaff v src/lib/chords.ts).
  if (sep === "-" && out.some((l) => l.split("-").length - 1 < l.length * 0.35)) return staff(bars, "--");
  return out.join("\n");
}

console.log(JSON.parse(readFileSync(process.argv[2], "utf8")).map((r) => staff(r)).join("\n\n"));

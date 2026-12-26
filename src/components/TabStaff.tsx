"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { layoutChordLine, tabPrefix, wrapTab } from "@/lib/chords";

const PROBE = 40;

// Tablatura, prelomljena na taktnicah, da ne sega čez desni rob. Širino da najbližji
// prednik z data-tab-fit (ne lastni ovoj: ta je širok kot vsebina); brez njega ni preloma.
export default function TabStaff({
  lines,
  header,
  display,
  renderChord,
}: {
  lines: string[];
  header: { col: number; name: string }[] | null;
  display: (name: string) => string;
  renderChord: (name: string, index: number) => ReactNode;
}) {
  const probeRef = useRef<HTMLSpanElement>(null);
  const [maxCols, setMaxCols] = useState(Infinity);
  useEffect(() => {
    const probe = probeRef.current;
    const box = probe?.closest<HTMLElement>("[data-tab-fit]");
    if (!probe || !box) return;
    // Opazovana sta širina prostora in velikost pisave (širina merilnega niza).
    const ro = new ResizeObserver(() => {
      const ch = probe.offsetWidth / PROBE;
      const cs = getComputedStyle(box);
      const width = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (ch > 0 && width > 0) setMaxCols(Math.max(12, Math.floor(width / ch)));
    });
    ro.observe(probe);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  const prefix = useMemo(() => tabPrefix(lines), [lines]);
  const rows = useMemo(() => wrapTab(lines, maxCols), [lines, maxCols]);
  const chords = (header ?? []).map((c, j) => ({ ...c, j }));

  return (
    <div className="relative w-max whitespace-pre">
      <span aria-hidden className="invisible absolute h-0 w-0 overflow-hidden">
        <span ref={probeRef} className="inline-block">
          {"0".repeat(PROBE)}
        </span>
      </span>
      {rows.map((row, r) => {
        const lead = r ? prefix : 0;
        const isLast = r === rows.length - 1;
        // Akord točno nad taktnico sodi k taktu za njo.
        const own = chords
          .filter((c) => (r === 0 || c.col >= row.from - 1) && (isLast || c.col < row.to - 1))
          .map((c) => ({ ...c, col: Math.max(0, c.col - row.from) + lead }));
        return (
          <div key={r} className={r ? "mt-[0.7em]" : undefined}>
            {own.length > 0 && (
              <div className="font-bold text-(--cv-chord)">
                {layoutChordLine(own, display).map((c, k) => (
                  <span key={own[k].j}>
                    {" ".repeat(c.pad)}
                    {renderChord(c.name, own[k].j)}
                  </span>
                ))}
              </div>
            )}
            {lines.map((l, j) => {
              const start = l.slice(0, lead);
              return (
                <div key={j}>
                  {row.atBar ? start : start.replace("|", " ")}
                  {l.slice(row.from, row.to) || " "}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

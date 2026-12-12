import { useLayoutEffect, useRef } from "react";
import { copyParts } from "../data/shortTitle.ts";
import "./CopyName.css";

/** A speech or theme name in at most `lines` lines, cut at a word with "…" when it is longer. A copy's "(copy 2)"
 *  always shows, after the last word that fits. */
export function CopyName({ name, lines = 1 }: { name: string; lines?: number }) {
  const box = useRef<HTMLSpanElement>(null), base = useRef<HTMLSpanElement>(null);
  const parts = copyParts(name) ?? { base: name, tag: undefined };
  const full = parts.base;
  useLayoutEffect(() => {
    const element = box.current, text = base.current;
    if (!element || !text) return;
    // Words with the space after them, or characters for a name without spaces (Mandarin).
    const units = /\s/u.test(full) ? full.split(/(?<=\s)/u) : [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(full)].map(part => part.segment);
    const fits = () => element.scrollHeight <= element.clientHeight + 1;
    const fit = () => {
      // Writing the same text would still throw away the layout that fits() reads.
      if (text.textContent !== full) text.textContent = full;
      if (fits()) return;
      let low = 1, high = units.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        text.textContent = units.slice(0, middle).join("").trimEnd() + "…";
        if (fits()) low = middle; else high = middle - 1;
      }
      text.textContent = units.slice(0, low).join("").trimEnd() + "…";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [full, lines]);
  return <span ref={box} className="copy-name" style={{ "--copy-name-lines": lines } as React.CSSProperties}>
    <span ref={base}>{full}</span>{parts.tag && <> <span className="copy-name-tag">{parts.tag}</span></>}
  </span>;
}

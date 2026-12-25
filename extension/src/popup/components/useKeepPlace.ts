import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Below this line a firm header is still in its own place, above it the firm is being read. */
const READING_LINE = 80;

/**
 * Keeps the operator's place in the long firm list. When the records of the
 * firm being read disappear (charged or moved), the page would otherwise jump
 * past the following firms. A new search or filter starts from the top.
 */
export function useKeepPlace(list: RefObject<HTMLElement>, firmKeys: readonly string[], query: string) {
  const reading = useRef<{ key: string; index: number } | null>(null);
  const lastQuery = useRef(query);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    const note = () => {
      reading.current = null;
      const sections = list.current?.querySelectorAll<HTMLElement>("[data-firm-key]") ?? [];
      for (const [index, section] of [...sections].entries()) {
        if (section.getBoundingClientRect().top >= READING_LINE) break;
        reading.current = { key: section.dataset.firmKey!, index };
      }
    };
    window.addEventListener("scroll", note, { passive: true });
    return () => window.removeEventListener("scroll", note);
  }, [list]);

  useLayoutEffect(() => {
    const place = reading.current;
    const newQuery = lastQuery.current !== query;
    lastQuery.current = query;
    const sections = list.current?.querySelectorAll<HTMLElement>("[data-firm-key]");
    if (!place || !sections?.length) return;
    if (newQuery) {
      sections[0].scrollIntoView?.();
      return;
    }
    const same = [...sections].find(section => section.dataset.firmKey === place.key);
    const target = same ?? sections[Math.min(place.index, sections.length - 1)];
    // Still inside the same firm: nothing to correct.
    if (same && same.getBoundingClientRect().bottom > READING_LINE) return;
    // Rows above get their real height a few frames after the jump. Saving the
    // session renders again meanwhile, so only a newer jump may stop this.
    let left = 6;
    const settle = () => {
      target.scrollIntoView?.();
      if (left-- > 0) frame.current = requestAnimationFrame(settle);
    };
    cancelAnimationFrame(frame.current);
    settle();
  }, [list, firmKeys, query]);
}

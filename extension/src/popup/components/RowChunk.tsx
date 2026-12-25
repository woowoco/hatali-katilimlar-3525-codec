import { useEffect, useRef, useState, type ReactNode } from "react";

const ROW_HEIGHT = 41;

interface Props {
  count: number;
  columns: number;
  children: () => ReactNode;
}

/**
 * A block of table rows that is drawn only near the visible area. Elsewhere an
 * empty row keeps its height, so thousands of records scroll as one list.
 */
export function RowChunk({ count, columns, children }: Props) {
  const body = useRef<HTMLTableSectionElement>(null);
  const rowHeight = useRef(ROW_HEIGHT);
  const latestCount = useRef(count);
  latestCount.current = count;
  // Without an observer (tests) every row is drawn.
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !body.current) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (!entry.isIntersecting) rowHeight.current = entry.boundingClientRect.height / latestCount.current || ROW_HEIGHT;
      setNear(entry.isIntersecting);
    }, { rootMargin: "1200px 0px" });
    observer.observe(body.current);
    return () => observer.disconnect();
  }, []);

  return (
    <tbody ref={body}>
      {near ? children() : <tr aria-hidden><td colSpan={columns} style={{ height: count * rowHeight.current, padding: 0 }} /></tr>}
    </tbody>
  );
}

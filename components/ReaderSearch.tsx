"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { findTextMatches } from "@/lib/readerSearch";

export default function ReaderSearch({ contentRef, contentVersion }: {
  contentRef: RefObject<HTMLDivElement | null>;
  contentVersion: readonly unknown[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [current, setCurrent] = useState(0);
  const matchesRef = useRef<HTMLElement[][]>([]);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 980px)");
    function onChange() {
      if (!media.matches) {
        setOpen(false);
        setQuery("");
      }
    }
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const content = contentRef.current;
    if (!open || !content || !query.trim()) {
      matchesRef.current = [];
      setCount(0);
      return;
    }

    const matches: HTMLElement[][] = [];
    content.querySelectorAll<HTMLElement>(".bilingual-table .verse-text").forEach((verse) => {
      const walker = document.createTreeWalker(verse, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          return node.parentElement?.closest(".screen-reader-only, .inline-editor")
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
      });
      const nodes: { node: Text; start: number; end: number }[] = [];
      let text = "";
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const start = text.length;
        text += node.data;
        nodes.push({ node, start, end: text.length });
      }
      const ranges = findTextMatches(text, query);
      const groups: HTMLElement[][] = ranges.map(() => []);
      for (let i = ranges.length - 1; i >= 0; i--) {
        const range = ranges[i];
        for (let j = nodes.length - 1; j >= 0; j--) {
          const part = nodes[j];
          const start = Math.max(range.start, part.start) - part.start;
          const end = Math.min(range.end, part.end) - part.start;
          if (start >= end) continue;
          const selected = part.node.splitText(start);
          selected.splitText(end - start);
          const mark = document.createElement("mark");
          mark.className = "reader-search-match";
          selected.replaceWith(mark);
          mark.appendChild(selected);
          groups[i].unshift(mark);
        }
      }
      matches.push(...groups);
    });
    matchesRef.current = matches;
    setCount(matches.length);
    setCurrent(0);
    if (matches[0]) {
      matches[0].forEach((mark) => mark.classList.add("current"));
      matches[0][0].scrollIntoView({ block: "center", behavior: "instant" });
    }

    return () => {
      matches.forEach((group) => group.forEach((mark) => {
        if (mark.parentNode) mark.replaceWith(document.createTextNode(mark.textContent ?? ""));
      }));
      matchesRef.current = [];
    };
  }, [open, query, contentRef, contentVersion]);

  function move(direction: number) {
    const matches = matchesRef.current;
    if (!matches.length) return;
    const next = (current + direction + matches.length) % matches.length;
    matches[current]?.forEach((mark) => mark.classList.remove("current"));
    matches[next].forEach((mark) => mark.classList.add("current"));
    setCurrent(next);
    matches[next][0].scrollIntoView({ block: "center", behavior: "smooth" });
  }

  function close() {
    setOpen(false);
    setQuery("");
    toggleRef.current?.focus();
  }

  return (
    <div className="reader-search">
      <button ref={toggleRef} type="button" className="reader-search-toggle"
        aria-label="Keresés a hetiszakaszban" aria-expanded={open}
        aria-controls="reader-search-bar" onClick={() => open ? close() : setOpen(true)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" />
        </svg>
      </button>
      {open && (
        <div id="reader-search-bar" className="reader-search-bar" role="search" aria-label="Keresés a hetiszakaszban">
          <input type="search" autoFocus aria-label="Keresett szöveg" placeholder="Keresés a szövegben"
            value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") { event.stopPropagation(); close(); }
              if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); move(event.shiftKey ? -1 : 1); }
            }} />
          <span className="reader-search-count" role="status" aria-live="polite">
            {query.trim() ? count ? `${current + 1}/${count}` : "Nincs találat" : ""}
          </span>
          <button type="button" aria-label="Előző találat" disabled={!count} onClick={() => move(-1)}>‹</button>
          <button type="button" aria-label="Következő találat" disabled={!count} onClick={() => move(1)}>›</button>
          <button type="button" aria-label="Keresés bezárása" onClick={close}>×</button>
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import ActionIcon from "./ActionIcon";
import SourceDialog from "./SourceDialog";

type Entry = {
  mapRef: string; ref: string; path: string; sourceRef: string;
  commentator: string; segment: string; question: string;
};

function slugPart(value: string, fallback: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .trim().replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "") || fallback;
}

function entryHref(parasha: string, entry: Entry): string {
  const [, chapter, verse] = entry.mapRef.split(".");
  return `/${encodeURIComponent(parasha)}/${chapter}/${verse}/${encodeURIComponent(slugPart(entry.commentator, "forras"))}/${encodeURIComponent(slugPart(entry.segment, "teljes_vers"))}`;
}

export default function SourceHistory({ slug }: { slug: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [permalinkError, setPermalinkError] = useState("");
  const [source, setSource] = useState<{ mapRef: string; ref: string; path: string } | null>(null);

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
    fetch(`${api}/source-history/${encodeURIComponent(slug)}`, { signal: controller.signal, cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ entries: Entry[] }>;
      })
      .then((data) => setEntries(data.entries))
      .catch((err: Error) => {
        if (err.name !== "AbortError") setError("A fordítási előzmények nem tölthetők be.");
      });
    return () => controller.abort();
  }, [opened, slug]);

  useEffect(() => {
    const pathname = window.location.pathname;
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length !== 5 || parts[0] !== slug || !/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2])) return;

    let active = true;
    const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
    fetch(`${api}/source-history/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ entries: Entry[] }>;
      })
      .then((data) => {
        if (!active) return;
        const match = data.entries.find((entry) => entryHref(slug, entry) === pathname);
        if (match) {
          setPermalinkError("");
          setSource(match);
        } else {
          setPermalinkError("Ez az AI-fordításos magyarázat már nem érhető el.");
        }
      })
      .catch(() => {
        if (active) setPermalinkError("Az AI-fordításos magyarázat nem tölthető be.");
      });
    return () => { active = false; };
  }, [slug]);

  return (
    <>
      {permalinkError && <p className="upload-error" role="alert">{permalinkError}</p>}
      <button type="button" aria-label="AI-fordítások előzményei" onClick={() => {
        setEntries(null); setError(""); setOpened(true); dialog.current?.showModal();
      }}><ActionIcon name="history" /></button>
      <dialog ref={dialog} className="upload-dialog history-dialog" aria-labelledby="history-title" onClose={() => setOpened(false)}>
        <div className="upload-dialog-header">
          <div><p className="history-eyebrow">Aktuális hetiszakasz</p><h2 id="history-title">AI-fordítások</h2></div>
          <button type="button" aria-label="Bezárás" onClick={() => dialog.current?.close()}>×</button>
        </div>
        <p className="history-intro">Az adott hetiszakaszhoz már elkészült, minden olvasó számára elérhető magyarázói fordítások.</p>
        {error ? <p className="upload-error" role="alert">{error}</p> : !entries ? <p role="status">Betöltés…</p> :
          entries.length === 0 ? <p className="history-empty">Ehhez a hetiszakaszhoz még nincs elkészült forrásfordítás.</p> :
          <ul className="history-list">
            {entries.map((entry, index) => {
              const [, chapter, verse] = entry.mapRef.split(".");
              return <li key={`${entry.mapRef}-${entry.ref}-${entry.path}-${index}`}>
                <div className="history-meta">
                  <a href={`/${encodeURIComponent(slug)}/${chapter}/${verse}`}>{chapter}:{verse} ↗</a>
                  <span>{entry.commentator}</span>
                </div>
                <p className="history-segment" dir="auto">{entry.segment || "A teljes vers összefüggése"}</p>
                <p className="history-question">{entry.question || "Kérdés nem érhető el."}</p>
                <a className="history-open" href={entryHref(slug, entry)}>
                  Fordítás megnyitása <span aria-hidden="true">→</span>
                </a>
                <small>{entry.sourceRef}</small>
              </li>;
            })}
          </ul>}
      </dialog>
      <SourceDialog source={source} onClose={() => {
        setSource(null);
        const parts = window.location.pathname.split("/").filter(Boolean);
        if (parts.length === 5 && parts[0] === slug) {
          window.history.replaceState(window.history.state, "", `/${parts.slice(0, 3).join("/")}`);
        }
      }} />
    </>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import ActionIcon from "./ActionIcon";
import SourceDialog from "./SourceDialog";

type Entry = {
  mapRef: string; ref: string; path: string; sourceRef: string;
  commentator: string; segment: string; question: string;
};

export default function SourceHistory({ slug }: { slug: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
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

  return (
    <>
      <button type="button" aria-label="AI-fordítások előzményei" title="AI-fordítások előzményei" onClick={() => {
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
                <button type="button" className="history-open" onClick={() => setSource(entry)}>
                  Fordítás megnyitása <span aria-hidden="true">→</span>
                </button>
                <small>{entry.sourceRef}</small>
              </li>;
            })}
          </ul>}
      </dialog>
      <SourceDialog source={source} onClose={() => setSource(null)} />
    </>
  );
}

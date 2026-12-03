"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { highlightNameChanges, initiallySelectedNames } from "@/lib/nameChanges";
import { useAuth } from "./AuthProvider";

type Selection = { text: string; ref: string };
type Proposal = { id: number; parasha: string; ref: string; hebrew: string; markdown: string; after: string; published: boolean; hebrew_match?: boolean };
type Preview = {
  hebrew: string; canonical: string; proposals: Proposal[];
  source_hebrew_match?: boolean;
  unresolved: { parasha: string; ref: string; hebrew: string; markdown: string; reason?: string }[];
  skipped: { parasha: string; line: number }[];
};
type Job = { id: string; state: string; progress: number; total: number; error: string; selected?: string | null; canonical?: string | null };
type JobDetail = Job & { result: Preview | null; applied_ids: number[]; undone: boolean };
type Overview = {
  rules: { hebrew: string; canonical: string }[];
  jobs: Job[];
  history: { id: string; hebrew: string; canonical: string; undone: boolean }[];
};

export default function TorahNames({ slug, contentRef }: { slug: string; contentRef: RefObject<HTMLDivElement | null> }) {
  const { request } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState<Selection>();
  const [canonical, setCanonical] = useState("");
  const [opened, setOpened] = useState(false);
  const [overview, setOverview] = useState<Overview>();
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<JobDetail>();
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    function select() {
      const current = window.getSelection();
      if (!current || current.isCollapsed || current.rangeCount !== 1) return;
      const range = current.getRangeAt(0);
      const element = (node: Node) => node instanceof Element ? node : node.parentElement;
      const start = element(range.startContainer)?.closest<HTMLElement>("span.verse-text");
      const end = element(range.endContainer)?.closest<HTMLElement>("span.verse-text");
      if (!start || start !== end || !contentRef.current?.contains(start)) return;
      const match = start.className.match(/\bvrs-ch(\d+)-vrs(\d+)\b/);
      const text = current.toString().trim();
      if (match && text && text.length <= 100) setSelection({ text, ref: `${match[1]}:${match[2]}` });
    }
    document.addEventListener("selectionchange", select);
    return () => document.removeEventListener("selectionchange", select);
  }, [contentRef]);

  const loadOverview = useCallback(async () => {
    const response = await request("/admin/torah-names");
    setOverview(await response.json() as Overview);
  }, [request]);
  const loadJob = useCallback(async (id: string) => {
    const response = await request(`/admin/torah-names/preview/${id}`);
    return await response.json() as JobDetail;
  }, [request]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    loadOverview().catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [opened, loadOverview]);

  useEffect(() => {
    if (!opened || !jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const next = await loadJob(jobId);
        if (!active) return;
        if (next.state === "done") setChecked(initiallySelectedNames(next.result?.proposals ?? []));
        setJob({ ...next, id: jobId });
        if (next.state === "running") timer = setTimeout(update, 3000);
        else await loadOverview();
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "A névkeresés nem tölthető be.");
      }
    }
    void update();
    return () => { active = false; clearTimeout(timer); };
  }, [opened, jobId, loadJob, loadOverview]);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      window.dispatchEvent(new Event("content-edited"));
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "A művelet nem sikerült.");
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, body?: object) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
  });

  return (
    <>
      <button type="button" className="translation-preview-toggle" onClick={() => {
        setOpened(true); setError(""); dialog.current?.showModal();
      }}>Nevek egységesítése</button>
      <dialog ref={dialog} className="upload-dialog translation-dialog" aria-labelledby="names-title" onClose={() => setOpened(false)}>
        <div className="upload-dialog-header">
          <h2 id="names-title">Nevek egységesítése</h2>
          <button type="button" aria-label="Bezárás" onClick={() => dialog.current?.close()}>×</button>
        </div>
        {error && <p className="upload-error" role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <p>Jelölj ki egy magyar vagy héber nevet a szövegben, majd nyisd meg ezt az ablakot. A kijelölésnek egy versen belül kell lennie.</p>
        <p>Kijelölt név: <strong>{selection ? `${selection.text} (${selection.ref})` : "nincs"}</strong></p>
        <label>Kívánt névalak{" "}
          <input value={canonical} maxLength={100} onChange={(event) => setCanonical(event.target.value)} />
        </label>
        <div className="translation-actions">
          <button type="button" disabled={!selection || !canonical.trim() || busy} onClick={() => {
            if (!selection) return;
            void perform(async () => {
              const response = await post("/admin/torah-names/preview", {
                slug, ref: selection.ref, selected: selection.text, canonical: canonical.trim(),
              });
              const result: { id: string } = await response.json();
              setJob(undefined); setJobId(result.id);
            });
          }}>Találatok keresése AI-val</button>
        </div>
        <p>A keresés az összes meglévő AI-verset modellhívásokkal vizsgálja, így költségesebb és hosszabb lehet; az ablak bezárása után is fut. Az AI tévedhet, ezért a találatokat és a ragozást ellenőrizd.</p>
        {overview && <>
          <details>
            <summary>Névszabályok ({overview.rules.length})</summary>
            {overview.rules.map((rule) => <p key={rule.hebrew}>{rule.hebrew} → {rule.canonical}</p>)}
          </details>
          <details>
            <summary>Korábbi keresések</summary>
            {overview.jobs.map((entry) => <p key={entry.id}>
              <button type="button" onClick={() => { if (entry.id !== jobId) { setJob(undefined); setJobId(entry.id); } }}>
                {entry.selected && entry.canonical ? `${entry.selected} → ${entry.canonical} – ` : ""}
                {entry.state} ({entry.progress}/{entry.total}) – {entry.id.slice(0, 8)}
              </button> {entry.error}
            </p>)}
          </details>
          <details>
            <summary>Visszavonás</summary>
            <p>A kiválasztott korábbi módosításokat és névszabályt vonja vissza; a később generált verseket nem.</p>
            {overview.history.map((entry) => <p key={entry.id}>{entry.hebrew} → {entry.canonical}{" "}
              <button type="button" disabled={entry.undone || busy} onClick={() => void perform(async () => {
                await post(`/admin/torah-names/${entry.id}/undo`);
                setJob(undefined); setJobId("");
              })}>{entry.undone ? "Visszavonva" : "Visszavonás"}</button>
            </p>)}
          </details>
        </>}
        {job && <p role="status">Keresés: {job.state === "done" ? "előnézet" : job.state === "applied" ?
          (job.undone ? "visszavonva" : "alkalmazva") : job.state} ({job.progress}/{job.total}) {job.error}</p>}
        {(job?.state === "done" || job?.state === "applied") && job.result && <>
          <p>Héber név: <strong>{job.result.hebrew}</strong>; kívánt alak: <strong>{job.result.canonical}</strong></p>
          {job.result.source_hebrew_match === false && <p role="alert">A kijelölt vers héber szövegében ez a név nem szerepel; az AI következtette ki. Ellenőrizd a héber azonosítást a szabály mentése előtt.</p>}
          {job.state === "done" ? <p>A bejelölt AI-versek módosulnak a lenti gomb megnyomásakor; a hagyományos szöveg nem. A héber név nélküli találatok alapból nincsenek bejelölve: ellenőrizd, ugyanarra a személyre utalnak-e. A már publikált AI-szakaszok azonnal megváltoznak. A szabály a jövőbeli fordításokba is bekerül.</p> :
            <p>A mentéskor {job.applied_ids.length} vers módosult{job.undone ? ", ezt azóta visszavontad" : ""}. Az itt látható szöveg a mentéskori előnézet, azóta szerkesztés történhetett.</p>}
          {job.state === "applied" && !job.undone && job.result.proposals.length > job.applied_ids.length &&
            <div className="translation-actions">
              <button type="button" disabled={busy} onClick={() => void perform(async () => {
                const response = await post(`/admin/torah-names/preview/${jobId}/remaining`);
                const next: { id: string; count: number } = await response.json();
                setJob(undefined); setJobId(next.id);
                setNotice(`${next.count} korábban kihagyott találat új előnézete elkészült, AI-hívás nélkül. Ellenőrizd és alkalmazd a kiválasztottakat.`);
              })}>Kihagyott találatok új előnézete AI-hívás nélkül</button>
            </div>}
          <div className="translation-verses">
            {job.result.proposals.map((proposal) => <details key={proposal.id}>
              <summary>{proposal.parasha} · {proposal.ref} {proposal.published ? "– ÉLES" : ""}{proposal.hebrew_match === false ? " – a héber név nem található" : ""}</summary>
              {job.state === "done" ? <label><input type="checkbox" checked={checked.has(proposal.id)} onChange={(event) => {
                setChecked((previous) => {
                  const next = new Set(previous);
                  if (event.target.checked) next.add(proposal.id); else next.delete(proposal.id);
                  return next;
                });
              }} /> Ezt módosítom</label> : <p>{job.applied_ids.includes(proposal.id) ? "Alkalmazva" : "Kihagyva"} a mentéskor</p>}
              <p>Héber: {proposal.hebrew}</p>
              <p>Előtte: <HighlightedChange text={proposal.markdown} other={proposal.after} /></p>
              <p>Utána: <HighlightedChange text={proposal.after} other={proposal.markdown} /></p>
            </details>)}
          </div>
          <details>
            <summary>Nem módosított vagy bizonytalan jelöltek ({job.result.unresolved.length})</summary>
            {job.state === "applied" && !job.undone && job.result.unresolved.length > 0 && <>
              <p>Csak ezeket a verseket ellenőrzi újra AI-val; a hívás költséggel járhat. A javaslatot alkalmazás előtt ellenőrizd.</p>
              <button type="button" disabled={busy} onClick={() => void perform(async () => {
                const response = await post(`/admin/torah-names/preview/${jobId}/retry-unresolved`);
                const next: { id: string; count: number } = await response.json();
                setJob(undefined); setJobId(next.id);
                setNotice(`${next.count} bizonytalan vers újraellenőrzése elindult.`);
              })}>Bizonytalan találatok újraellenőrzése AI-val</button>
            </>}
            {job.result.unresolved.map((entry) => <details key={`${entry.parasha}:${entry.ref}`}>
              <summary>{entry.parasha} · {entry.ref} {entry.reason}</summary>
              <p>Héber: {entry.hebrew}</p><p>AI: {entry.markdown}</p>
            </details>)}
          </details>
          <details>
            <summary>Forráseltérés miatt kihagyott sorok ({job.result.skipped.length})</summary>
            {job.result.skipped.map((entry) => <p key={`${entry.parasha}:${entry.line}`}>{entry.parasha} · {entry.line}. sor</p>)}
          </details>
          {job.state === "done" && <div className="translation-actions">
            <button type="button" disabled={busy} onClick={() => void perform(async () => {
              const ids = [...checked];
              const response = await post(`/admin/torah-names/preview/${jobId}/apply`, { ids });
              const result: { count: number } = await response.json();
              setJob((previous) => previous ? { ...previous, state: "applied", applied_ids: ids, undone: false } : previous);
              setNotice(`A névszabályt és ${result.count} AI-vers módosítását elmentetted. Ahol az AI-fordítás publikus, ott a módosítás azonnal látható; a hagyományos szöveg nem változott.`);
            })}>Szabály mentése és {checked.size} módosítás alkalmazása</button>
            {checked.size === 0 && <p role="alert">Nincs bejelölt csere: csak a szabály mentődik, meglévő vers nem változik.</p>}
          </div>}
        </>}
      </dialog>
    </>
  );
}

function HighlightedChange({ text, other }: { text: string; other: string }) {
  return <>{highlightNameChanges(text, other).map((part, index) =>
    part.changed ? <mark key={index}>{part.text}</mark> : part.text)}</>;
}

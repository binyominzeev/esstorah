"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { NavBook } from "@/lib/types";
import { useAuth } from "./AuthProvider";
import ActionIcon from "./ActionIcon";

type Summary = {
  book: string; name: string; slug: string; total: number; translated: number;
  mode: "ai" | "traditional"; available: number; issues: number; error?: string;
};
type Verse = {
  ref: string; hebrew: string; traditional: string; issue: boolean; stale: boolean; failure: string | null;
  translation: { markdown: string; model: string; prompt_hash: string; warnings: string[] } | null;
};
type Detail = {
  mode: "ai" | "traditional";
  verses: Verse[];
  issues: { line: number; chapter: number; hebrew: number[]; hungarian: number[] }[];
  job: { state: string; done: number; total: number; error: string } | null;
};

export default function TorahTranslations({ nav, activeSlug }: { nav: NavBook[]; activeSlug: string }) {
  const { request } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [overview, setOverview] = useState<{ parashot: Summary[] }>();
  const [slug, setSlug] = useState("");
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [overwrite, setOverwrite] = useState(false);

  const activeParasha = nav.flatMap((book) =>
    book.parashot.map((parasha) => ({ book: book.name, ...parasha })),
  ).find((parasha) => parasha.slug === activeSlug);
  const activeTranslationSlug = overview?.parashot.find((parasha) =>
    parasha.book === activeParasha?.book && parasha.name === activeParasha.name,
  )?.slug;
  const parashaOrder = new Map<string, number>();
  let order = 0;
  for (const book of nav) {
    for (const parasha of book.parashot) {
      parashaOrder.set(`${book.name}/${parasha.name}`, order++);
    }
  }
  const orderedParashot = overview ? [...overview.parashot].sort((a, b) =>
    (parashaOrder.get(`${a.book}/${a.name}`) ?? Number.MAX_SAFE_INTEGER)
    - (parashaOrder.get(`${b.book}/${b.name}`) ?? Number.MAX_SAFE_INTEGER),
  ) : [];

  const loadOverview = useCallback(async () => {
    const response = await request("/admin/torah-translations");
    const next = await response.json() as { parashot: Summary[] };
    setOverview(next);
    const currentNavParasha = nav.flatMap((book) =>
      book.parashot.map((parasha) => ({ book: book.name, ...parasha })),
    ).find((parasha) => parasha.slug === activeSlug);
    const currentTranslationSlug = next.parashot.find((parasha) =>
      parasha.book === currentNavParasha?.book && parasha.name === currentNavParasha.name,
    )?.slug;
    setSlug((current) => current || currentTranslationSlug || "");
  }, [request, nav, activeSlug]);
  const loadDetail = useCallback(async (selected: string) => {
    const response = await request(`/admin/torah-translations/${encodeURIComponent(selected)}`);
    return await response.json() as Detail;
  }, [request]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    loadOverview().catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [opened, loadOverview]);

  useEffect(() => {
    if (!opened || !slug) { setDetail(undefined); return; }
    let active = true;
    setDetail(undefined);
    loadDetail(slug).then((next) => { if (active) setDetail(next); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [opened, slug, loadDetail]);

  const activeJob = detail?.job?.state === "queued" || detail?.job?.state === "running";
  useEffect(() => {
    if (!opened || !slug || !activeJob) return;
    let active = true;
    const timer = setInterval(() => {
      loadDetail(slug).then((next) => {
        if (!active) return;
        setDetail(next);
        if (next.job?.state !== "queued" && next.job?.state !== "running") {
          void loadOverview().catch((err: Error) => { if (active) setError(err.message); });
          window.dispatchEvent(new Event("content-edited"));
        }
      }).catch((err: Error) => { if (active) setError(err.message); });
    }, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [opened, slug, activeJob, loadDetail, loadOverview]);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await loadOverview();
      if (slug) setDetail(await loadDetail(slug));
      window.dispatchEvent(new Event("content-edited"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "A művelet nem sikerült.");
    } finally {
      setBusy(false);
    }
  }

  function open() {
    setError("");
    setDetail(undefined);
    setSlug(activeTranslationSlug ?? "");
    setOpened(true);
    dialog.current?.showModal();
  }

  function close() {
    dialog.current?.close();
    setOpened(false);
  }

  const selected = overview?.parashot.find((p) => p.slug === slug);
  const readerSlug = selected && nav.find((b) => b.name === selected.book)?.parashot.find((p) => p.name === selected.name)?.slug;

  return (
    <>
      <button type="button" aria-label="Tórafordítások kezelése" title="Tórafordítások kezelése" onClick={open}><ActionIcon name="translate" /></button>
      <dialog ref={dialog} className="upload-dialog translation-dialog" aria-labelledby="translation-title"
        onClose={() => setOpened(false)}>
        <div className="upload-dialog-header">
          <h2 id="translation-title">Tórafordítások</h2>
          <button type="button" aria-label="Bezárás" onClick={close}>×</button>
        </div>
        {error && <p className="upload-error" role="alert">{error}</p>}
        {!overview ? <p role="status">Betöltés…</p> : (
          <>
            <label>
              Hetiszakasz{" "}
              <select value={slug} disabled={busy} onChange={(event) => { setDetail(undefined); setSlug(event.target.value); setOverwrite(false); }}>
                <option value="">Válassz hetiszakaszt</option>
                {orderedParashot.map((p) => (
                  <option key={`${p.book}/${p.name}`} value={p.slug}>
                    {p.book} · {p.name}: {p.mode === "ai" ? "AI" : "hagyományos"}; {p.available}/{p.total} használható, {p.translated} elkészült{p.issues ? `, ${p.issues} forráshiba` : ""}
                  </option>
                ))}
              </select>
            </label>
            {selected?.error && <p role="alert">{selected.error}</p>}
            {slug && !detail && <p role="status">Hetiszakasz betöltése…</p>}
            {detail && (
              <>
                <p>Publikus fordítás ({selected?.name}): <strong>{detail.mode === "ai" ? "AI" : "hagyományos"}</strong></p>
                <div className="translation-actions">
                  <button type="button" disabled={busy} onClick={() => void perform(async () => {
                    await request(`/admin/torah-translations/${encodeURIComponent(slug)}/mode`, {
                      method: "PUT", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ mode: detail.mode === "traditional" ? "ai" : "traditional" }),
                    });
                  })}>{detail.mode === "traditional" ? "AI-fordítás közzététele" : "Hagyományos fordítás közzététele"}</button>
                </div>
                <p>A beállítás csak erre a hetiszakaszra vonatkozik. AI-módban az elkészült és aktuális fordítások láthatók; a hiányzó vagy elavult részeken a hagyományos szöveg marad. A később elkészülő vagy szerkesztett fordítások is élesek lesznek.</p>
                <div className="translation-actions">
                  <button type="button" disabled={busy || activeJob} onClick={() => void perform(async () => {
                    await request(`/admin/torah-translations/${encodeURIComponent(slug)}/generate`, {
                      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overwrite }),
                    });
                    setOverwrite(false);
                  })}>{overwrite ? "Összes újragenerálása" : "Hiányzó fordítások készítése"}</button>
                  <label><input type="checkbox" checked={overwrite} disabled={busy || activeJob}
                    onChange={(event) => setOverwrite(event.target.checked)} /> Meglévő fordítások felülírása is</label>
                </div>
                {overwrite && <p role="alert">Az újragenerálás a kézi módosításokat is felülírhatja, és AI-módban az eredmény éles lesz.</p>}
                {detail.job && <p role="status">Generálás: {detail.job.state} ({detail.job.done}/{detail.job.total})
                  {detail.job.error && <span className="translation-job-error"> {detail.job.error}</span>}</p>}
                {detail.issues.length > 0 && (
                  <details>
                    <summary>Forráseltérések ({detail.issues.length}) – az érintett sorok kimaradnak</summary>
                    {detail.issues.map((issue) => <p key={issue.line}>Sor {issue.line}, {issue.chapter}. fejezet:
                      héber {issue.hebrew.join(", ") || "–"}; magyar {issue.hungarian.join(", ") || "–"}</p>)}
                  </details>
                )}
                <p>A hetiszakasz oldalán mindig a publikus fordítás látható; a pászukra kattintva azt szerkesztheted.</p>
                <div className="translation-verses">
                  {detail.verses.map((verse) => (
                    <details key={verse.ref}>
                      <summary>
                        {readerSlug ? <a href={`/${encodeURIComponent(readerSlug)}/${verse.ref.replace(":", "/")}`} onClick={close}>{verse.ref}</a> : verse.ref}
                        {" – "}{verse.issue ? "forráseltérés" : verse.failure ? "generálási hiba" : verse.stale ? "forrás megváltozott" :
                          !verse.translation ? "hiányzik" : "elkészült"}
                      </summary>
                      <p><strong>Hagyományos:</strong> {verse.traditional}</p>
                      {verse.failure && <p role="alert">{verse.failure}</p>}
                      {verse.translation && (
                        <>
                          <p><strong>AI:</strong> {verse.translation.markdown}</p>
                          <p>Modell: {verse.translation.model}; prompt: {verse.translation.prompt_hash.slice(0, 12)}</p>
                          {verse.translation.warnings.map((warning) => <p role="alert" key={warning}>{warning}</p>)}
                          <button type="button" disabled={busy || activeJob || verse.issue} onClick={() => {
                            if (!window.confirm(`${verse.ref}: az újragenerálás felülírja a kézi módosításokat, és AI-módban az eredmény éles lesz. Folytatod?`)) return;
                            void perform(async () => {
                              await request(`/admin/torah-translations/${encodeURIComponent(slug)}/generate`, {
                                method: "POST", headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ overwrite: true, refs: [verse.ref] }),
                              });
                            });
                          }}>Csak ezt újragenerálom</button>
                        </>
                      )}
                    </details>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

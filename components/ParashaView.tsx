"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { CommentaryEntry, NavBook, RowData } from "@/lib/types";
import { getAdjacentWeeks, type WeeklyDestination } from "@/lib/currentParasha";
import { safeEditedCommentaryToHtml, safeMarkdownToHtml } from "@/lib/safeMarkdown";
import BilingualTable from "./BilingualTable";
import TorahNames from "./TorahNames";
import CommentaryPanel from "./CommentaryPanel";
import ReaderSearch from "./ReaderSearch";
import { useAuth } from "./AuthProvider";

type LiveEdits = {
  verses: Record<string, string>;
  commentaries: Record<string, { title: string; body: string; level: number }>;
};

interface ActiveInfo {
  chapter: number;
  verse: number;
  book?: string;
}

interface BookmarkTarget {
  ref: string;
  kind: "question" | "answer";
  text: string;
}

/** One static page serves every /slug, /slug/chapter and /slug/chapter/verse URL (nginx maps them all here); this parses which one it is on mount. */
function parseLocation(slug: string): { chapter: number; verse: number | null } | null {
  const parts = window.location.pathname.split("/").filter(Boolean);
  if (parts[0] !== slug) return null;
  const chapter = Number(parts[1]);
  if (!parts[1] || Number.isNaN(chapter)) return null;
  const verse = parts[2] !== undefined ? Number(parts[2]) : null;
  return { chapter, verse: verse !== null && !Number.isNaN(verse) ? verse : null };
}

function preserveWeek(href: string): string {
  const week = new URLSearchParams(window.location.search).get("week");
  return week === null ? href : `${href}?week=${encodeURIComponent(week)}`;
}

export default function ParashaView({
  slug,
  rows,
  commentaries,
  chapters,
  nav,
}: {
  slug: string;
  chapters: number[];
  rows: RowData[];
  commentaries: CommentaryEntry[];
  nav: NavBook[];
}) {
  const { isAdmin, request } = useAuth();
  const [panelOpen, setPanelOpen] = useState(false);
  const [activeInfo, setActiveInfo] = useState<ActiveInfo | undefined>();
  const [currentChapter, setCurrentChapter] = useState<number | null>(null);
  const [aiDone, setAiDone] = useState<Set<string>>(new Set());
  const [bookmarkTarget, setBookmarkTarget] = useState<BookmarkTarget | undefined>();
  const [panelTab, setPanelTab] = useState<"questions" | "commentaries" | "rashi">("questions");
  const [selectedCommentary, setSelectedCommentary] = useState<string>();
  const [liveCommentaries, setLiveCommentaries] = useState<CommentaryEntry[]>([]);
  const [liveError, setLiveError] = useState("");
  const [editError, setEditError] = useState("");
  const [edits, setEdits] = useState<LiveEdits>({ verses: {}, commentaries: {} });
  const [editingVerse, setEditingVerse] = useState<string>();
  const [publicTranslation, setPublicTranslation] = useState<{ mode: "ai" | "traditional"; verses: Record<string, string> }>({ mode: "traditional", verses: {} });
  const [translationError, setTranslationError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewAi, setPreviewAi] = useState(false);
  const [previewVerses, setPreviewVerses] = useState<Record<string, string>>({});
  const [adjacentWeeks, setAdjacentWeeks] = useState<{ slug: string; previous: WeeklyDestination; next: WeeklyDestination } | null>(null);
  const [weeklyNavigationError, setWeeklyNavigationError] = useState(false);

  useEffect(() => {
    try {
      const week = new URLSearchParams(window.location.search).get("week");
      const adjacent = getAdjacentWeeks(slug, new Date(), nav, week === null ? undefined : Number(week));
      setAdjacentWeeks(adjacent && { slug, ...adjacent });
      setWeeklyNavigationError(false);
    } catch (error) {
      console.error("Nem sikerült meghatározni a szomszédos hetiszakaszokat:", error);
      setAdjacentWeeks(null);
      setWeeklyNavigationError(true);
    }
  }, [slug, nav]);
  const allCommentaries = useMemo(
    () => [...commentaries.filter((c) => !liveCommentaries.some((live) => live.id === c.id)), ...liveCommentaries]
      .map((c) => {
        const edit = edits.commentaries[c.id];
        return edit ? { ...c, html: safeEditedCommentaryToHtml(`${"#".repeat(edit.level)} ${edit.title}\n\n${edit.body}`) } : c;
      }),
    [commentaries, liveCommentaries, edits.commentaries],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const aiVerses = isAdmin && previewAi ? previewVerses : publicTranslation.verses;
  const searchContentVersion = useMemo(() => [rows, edits.verses, aiVerses, isAdmin, editingVerse], [rows, edits.verses, aiVerses, isAdmin, editingVerse]);
  const commentaryScrollRef = useRef<{ href: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
        const response = await fetch(`${api}/commentaries/${encodeURIComponent(slug)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: { commentaries: { id: string; markdown: string; verses: CommentaryEntry["verses"] }[] } = await response.json();
        if (active) {
          setLiveCommentaries(data.commentaries.map((c) => ({ id: c.id, html: safeMarkdownToHtml(c.markdown), verses: c.verses })));
          setLiveError("");
        }
      } catch {
        if (active) setLiveError("A frissen feltöltött kommentárok nem tölthetők be.");
      }
    }
    void load();
    window.addEventListener("commentaries-uploaded", load);
    return () => { active = false; window.removeEventListener("commentaries-uploaded", load); };
  }, [slug]);

  useEffect(() => {
    let active = true;
    let generation = 0;
    async function load() {
      const current = ++generation;
      try {
        const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
        const response = await fetch(`${api}/torah-translations/${encodeURIComponent(slug)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: { mode: "ai" | "traditional"; verses: Record<string, string> } = await response.json();
        if (active && current === generation) { setPublicTranslation(data); setTranslationError(""); }
      } catch {
        if (active && current === generation) {
          setPublicTranslation({ mode: "traditional", verses: {} });
          setTranslationError("A fordítási beállítás nem tölthető be; a hagyományos szöveg látható.");
        }
      }
    }
    void load();
    window.addEventListener("content-edited", load);
    return () => { active = false; window.removeEventListener("content-edited", load); };
  }, [slug]);

  useEffect(() => {
    if (!isAdmin || !previewAi) { setPreviewVerses({}); setPreviewError(""); return; }
    let active = true;
    let generation = 0;
    async function load() {
      const current = ++generation;
      try {
        const response = await request(`/admin/torah-translations/${encodeURIComponent(slug)}`);
        const data: { verses: { ref: string; translation: { markdown: string } | null }[] } = await response.json();
        if (active && current === generation) {
          setPreviewVerses(Object.fromEntries(data.verses.filter((v) => v.translation).map((v) => [v.ref, v.translation!.markdown])));
          setPreviewError("");
        }
      } catch (error) {
        if (active && current === generation) {
          setPreviewVerses({});
          setPreviewError(error instanceof Error ? error.message : "Az AI-előnézet nem tölthető be.");
        }
      }
    }
    void load();
    window.addEventListener("content-edited", load);
    return () => { active = false; window.removeEventListener("content-edited", load); };
  }, [slug, isAdmin, previewAi, request]);

  useEffect(() => {
    let active = true;
    let generation = 0;
    async function load() {
      const current = ++generation;
      try {
        const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
        const response = await fetch(`${api}/content-edits/${encodeURIComponent(slug)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: LiveEdits = await response.json();
        if (active && current === generation) { setEdits(data); setEditError(""); }
      } catch {
        if (active && current === generation) setEditError("A szerkesztett tartalom nem tölthető be.");
      }
    }
    void load();
    window.addEventListener("content-edited", load);
    return () => { active = false; window.removeEventListener("content-edited", load); };
  }, [slug]);

  // Verses that already have an AI summary: loaded once, then extended whenever a map finishes.
  useEffect(() => {
    const api = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
    fetch(`${api}/maps`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { done: string[] } | null) => {
        if (d) setAiDone((prev) => new Set([...prev, ...d.done]));
      })
      .catch(() => {});
  }, []);

  const markAiDone = useCallback((ref: string) => {
    setAiDone((prev) => (prev.has(ref) ? prev : new Set(prev).add(ref)));
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.querySelectorAll<HTMLElement>("a.verse-link[data-book]").forEach((a) => {
      const { book, chapter, verse } = a.dataset;
      const key = `${book}.${chapter}.${verse}`;
      const on = aiDone.has(key);
      const cls = `vrs-ch${chapter}-vrs${verse}`;
      a.classList.toggle("has-ai", on);
      container.querySelectorAll(`.${cls}`).forEach((n) => n.classList.toggle("has-ai", on));
    });
  }, [aiDone, rows, edits.verses, aiVerses, isAdmin, editingVerse]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const refs = new Set(allCommentaries.flatMap((c) => c.verses.map((v) => `${v.chapter}:${v.verse}`)));
    container.querySelectorAll<HTMLElement>("[data-href][data-chapter][data-verse]").forEach((el) => {
      const hasCommentary = refs.has(`${el.dataset.chapter}:${el.dataset.verse}`);
      el.classList.toggle("has-commentary", hasCommentary);
      if (hasCommentary) el.title = "Ehhez a pászukhoz kommentár tartozik";
    });
  }, [allCommentaries, rows, edits.verses, aiVerses, isAdmin, editingVerse]);

  useEffect(() => {
    if (!activeInfo) return;
    const container = containerRef.current;
    if (!container) return;
    const { chapter, verse } = activeInfo;
    container.querySelectorAll(".active-verse").forEach((el) => el.classList.remove("active-verse"));
    container.querySelectorAll("tr.active-row").forEach((el) => el.classList.remove("active-row"));
    const anchor = container.querySelector<HTMLElement>(`#ch${chapter}-vrs${verse}`);
    anchor?.classList.add("active-verse");
    container.querySelector<HTMLElement>(`strong.vrs-ch${chapter}-vrs${verse}`)?.classList.add("active-verse");
    anchor?.closest("tr")?.classList.add("active-row");
  }, [activeInfo, edits.verses, aiVerses, isAdmin, editingVerse]);

  function goToChapter(chapter: number) {
    containerRef.current
      ?.querySelector<HTMLElement>(`#chapter-${chapter}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function clearActive() {
    containerRef.current?.querySelectorAll(".active-verse").forEach((el) => el.classList.remove("active-verse"));
    containerRef.current?.querySelectorAll("tr.active-row").forEach((el) => el.classList.remove("active-row"));
  }

  function activateVerse(chapter: number, verse: number, scroll: boolean) {
    const container = containerRef.current;
    if (!container) return;
    clearActive();
    const anchor = container.querySelector<HTMLElement>(`#ch${chapter}-vrs${verse}`);
    const huNumber = container.querySelector<HTMLElement>(`strong.vrs-ch${chapter}-vrs${verse}`);
    anchor?.classList.add("active-verse");
    huNumber?.classList.add("active-verse");
    anchor?.closest("tr")?.classList.add("active-row");
    const book = anchor?.dataset.book;
    setActiveInfo({ chapter, verse, book });
    setPanelOpen(true);
    if (scroll) anchor?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // Initial load: highlight/scroll to whatever the URL (set by nginx's chapter/verse rewrite) asked for.
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const ref = params.get("bookmarkRef");
    const kind = params.get("bookmarkKind");
    const text = params.get("bookmarkText");
    if (ref && (kind === "question" || kind === "answer") && text?.trim()) {
      setBookmarkTarget({ ref, kind, text });
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
    }

    const target = parseLocation(slug);
    if (!target) return;
    if (target.verse !== null) {
      activateVerse(target.chapter, target.verse, true);
    } else {
      containerRef.current
        ?.querySelector<HTMLElement>(`#chapter-${target.chapter}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // Keep the URL in sync with whichever verse is currently in view while scrolling,
  // without pushing new history entries or touching the active-verse highlight.
  useEffect(() => {
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;

    let ticking = false;
    let skipUrlUpdate = false;
    function updateFromScroll() {
      ticking = false;
      const skipUrl = skipUrlUpdate;
      skipUrlUpdate = false;
      let headingChapter: number | null = null;
      container!.querySelectorAll<HTMLElement>('h1[id^="chapter-"]').forEach((h) => {
        if (h.getBoundingClientRect().top - 140 <= 0) headingChapter = Number(h.id.slice(8));
      });
      if (headingChapter !== null) setCurrentChapter(headingChapter);
      const anchors = container!.querySelectorAll<HTMLAnchorElement>("a.verse-link[data-chapter]");
      if (!anchors.length) return;
      const threshold = 140;
      let current: HTMLAnchorElement = anchors[0];
      anchors.forEach((a) => {
        if (a.getBoundingClientRect().top - threshold <= 0) current = a;
      });
      const { chapter, verse } = current.dataset;
      if (headingChapter === null && chapter) setCurrentChapter(Number(chapter));
      if (!chapter || !verse) return;
      if (skipUrl || commentaryScrollRef.current) return;
      const href = `/${encodeURIComponent(slug)}/${chapter}/${verse}`;
      if (window.location.pathname !== href) {
        window.history.replaceState(window.history.state, "", preserveWeek(href));
      }
    }
    function onScroll() {
      if (commentaryScrollRef.current) skipUrlUpdate = true;
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(updateFromScroll);
    }
    function cancelCommentaryScroll() {
      if (!commentaryScrollRef.current) return;
      clearTimeout(commentaryScrollRef.current.timer);
      commentaryScrollRef.current = null;
    }
    function finishCommentaryScroll() {
      const target = commentaryScrollRef.current;
      if (!target) return;
      cancelCommentaryScroll();
      window.history.replaceState(window.history.state, "", target.href);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    content.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scrollend", finishCommentaryScroll);
    content.addEventListener("scrollend", finishCommentaryScroll);
    window.addEventListener("wheel", cancelCommentaryScroll, { passive: true });
    window.addEventListener("touchstart", cancelCommentaryScroll, { passive: true });
    window.addEventListener("keydown", cancelCommentaryScroll);
    window.addEventListener("popstate", cancelCommentaryScroll);
    return () => {
      cancelCommentaryScroll();
      window.removeEventListener("scroll", onScroll);
      content.removeEventListener("scroll", onScroll);
      window.removeEventListener("scrollend", finishCommentaryScroll);
      content.removeEventListener("scrollend", finishCommentaryScroll);
      window.removeEventListener("wheel", cancelCommentaryScroll);
      window.removeEventListener("touchstart", cancelCommentaryScroll);
      window.removeEventListener("keydown", cancelCommentaryScroll);
      window.removeEventListener("popstate", cancelCommentaryScroll);
    };
  }, [slug, rows]);

  function extractVerseKey(el: Element): string | null {
    const id = el.getAttribute("id");
    if (id && /^ch\d+-vrs\d+$/.test(id)) return id;
    const cls = Array.from(el.classList).find((c) => /^vrs-ch\d+-vrs\d+$/.test(c));
    return cls ? cls.slice(4) : null;
  }

  function setHover(target: EventTarget | null, on: boolean) {
    const el = (target as HTMLElement | null)?.closest('[id^="ch"], [class*="vrs-ch"]');
    if (!el) return;
    const key = extractVerseKey(el);
    if (!key) return;
    containerRef.current?.querySelectorAll(`[id="${key}"], .vrs-${key}`).forEach((node) => {
      node.classList.toggle("verse-hover", on);
    });
  }

  function handleClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement;

    const commentaryEl = target.closest("[data-commentary-id]") as HTMLElement | null;
    if (commentaryEl) {
      e.preventDefault();
      const id = commentaryEl.getAttribute("data-commentary-id")!;
      const verseText = commentaryEl.closest('[class*="vrs-ch"]');
      const key = verseText && extractVerseKey(verseText);
      const match = key?.match(/^ch(\d+)-vrs(\d+)$/);
      if (match) {
        window.history.pushState(null, "", preserveWeek(`/${encodeURIComponent(slug)}/${match[1]}/${match[2]}`));
        activateVerse(Number(match[1]), Number(match[2]), false);
      }
      else setPanelOpen(true);
      setSelectedCommentary(id);
      setPanelTab("commentaries");
      return;
    }

    const verseEl = target.closest("[data-href][data-chapter][data-verse]") as HTMLElement | null;
    if (verseEl) {
      e.preventDefault();
      const chapter = Number(verseEl.dataset.chapter);
      const verse = Number(verseEl.dataset.verse);
      window.history.pushState(null, "", preserveWeek(verseEl.dataset.href!));
      setSelectedCommentary(undefined);
      activateVerse(chapter, verse, false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "Enter" && e.key !== " ") return;
    handleClick(e as unknown as React.MouseEvent);
  }

  const sefariaHref =
    activeInfo && activeInfo.book
      ? `https://www.sefaria.org/${activeInfo.book}.${activeInfo.chapter}.${activeInfo.verse}`
      : undefined;
  const sefariaLabel = activeInfo ? `${activeInfo.book ?? ""} ${activeInfo.chapter}:${activeInfo.verse}` : undefined;

  const mapRef = activeInfo && activeInfo.book ? `${activeInfo.book}.${activeInfo.chapter}.${activeInfo.verse}` : undefined;
  const weeklyNavigation = adjacentWeeks?.slug === slug ? adjacentWeeks : null;

  function weekLink(destination: WeeklyDestination, direction: "previous" | "next") {
    const label = `${direction === "previous" ? "Előző" : "Következő"} heti hetiszakasz: ${destination.parasha.name}`;
    const arrow = direction === "previous" ? "‹" : "›";
    if (!destination.parasha.available) {
      return <button type="button" disabled aria-label={`${label} – még nem érhető el`} title={`${label} – még nem érhető el`}>{arrow}</button>;
    }
    return (
      <Link href={`/${encodeURIComponent(destination.parasha.slug)}?week=${destination.week}`} aria-label={label} title={label}>
        {arrow}
      </Link>
    );
  }

  return (
    <div
      ref={containerRef}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onMouseOver={(e) => setHover(e.target, true)}
      onMouseOut={(e) => setHover(e.target, false)}
    >
      <ReaderSearch key={slug} contentRef={contentRef} contentVersion={searchContentVersion} />
      {(chapters.length > 1 || weeklyNavigation) && (
        <nav id="chapter-bar" aria-label="Fejezetek">
          {weeklyNavigation && weekLink(weeklyNavigation.previous, "previous")}
          {chapters.map((c) => (
            <button
              key={c}
              type="button"
              className={c === currentChapter ? "current" : ""}
              aria-current={c === currentChapter ? "true" : undefined}
              onClick={() => goToChapter(c)}
            >
              {c}
            </button>
          ))}
          {weeklyNavigation && weekLink(weeklyNavigation.next, "next")}
        </nav>
      )}
      <div ref={contentRef} className="content reader-content" role="region" aria-label="Tóraszöveg" tabIndex={0}>
        {weeklyNavigationError && <p className="qmap-error" role="alert">A heti navigáció nem érhető el.</p>}
        {editError && <p className="qmap-error" role="alert">{editError}</p>}
        {translationError && <p className="qmap-error" role="alert">
          {isAdmin ? translationError : "A szöveg frissítése nem sikerült."}
        </p>}
        {previewError && <p className="qmap-error" role="alert">{previewError}</p>}
        {isAdmin && <button type="button" className="translation-preview-toggle" onClick={() => {
          setEditingVerse(undefined);
          setPreviewAi((value) => !value);
        }}>{previewAi ? "Vissza a publikus fordításhoz" : "AI-fordítás előnézete"}</button>}
        {isAdmin && <TorahNames slug={slug} contentRef={contentRef} />}
        {isAdmin && (publicTranslation.mode !== "traditional" || previewAi) && (
          <p className="translation-note">{previewAi ? "Adminisztrátori AI-előnézet" : "AI-fordítás"};
            {" "}ahol nincs megfelelő fordítás, a hagyományos szöveg látható.</p>
        )}
        <BilingualTable rows={rows} slug={slug} isAdmin={isAdmin} edits={edits.verses} aiVerses={aiVerses} editing={editingVerse}
          onEdit={setEditingVerse} onClose={() => setEditingVerse(undefined)}
          onSaved={() => window.dispatchEvent(new Event("content-edited"))} />
      </div>
      <CommentaryPanel
        parasha={slug}
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        sefariaHref={sefariaHref}
        sefariaLabel={sefariaLabel}
        mapRef={mapRef}
        onMapDone={markAiDone}
        bookmarkTarget={bookmarkTarget}
        commentaries={allCommentaries}
        liveError={liveError}
        activeInfo={activeInfo}
        tab={panelTab}
        onTabChange={setPanelTab}
        selectedCommentary={selectedCommentary}
        onSelectVerse={(chapter, verse) => {
          setSelectedCommentary(undefined);
          const href = preserveWeek(`/${encodeURIComponent(slug)}/${chapter}/${verse}`);
          if (commentaryScrollRef.current) clearTimeout(commentaryScrollRef.current.timer);
          const timer = setTimeout(() => {
            if (commentaryScrollRef.current?.href !== href) return;
            commentaryScrollRef.current = null;
            window.history.replaceState(window.history.state, "", href);
          }, 8000);
          commentaryScrollRef.current = { href, timer };
          window.history.pushState(null, "", href);
          activateVerse(chapter, verse, true);
        }}
      />
    </div>
  );
}

"""Admin-managed Torah translations, generation jobs, and public selection."""
import asyncio
import hashlib
import json
import logging
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth_bookmarks import require_admin
from commentary_upload import content_path, edit_database, parasha_for_slug, revision
from import_commentary import normalize_name
import llm

log = logging.getLogger(__name__)
router = APIRouter()
PROMPT = Path(__file__).with_name("torah_translation_prompt.txt")
MODEL = os.environ.get("TORAH_TRANSLATION_MODEL", "gpt-6-luna")
MAX_BATCH = 20
MAX_BATCH_CHARS = 12000
slots = asyncio.Semaphore(1)
HU_MARKER = re.compile(r"\*\*(\d+)\.\*\*")
HE_MARKER = re.compile(r"\*\*\{([^}]+)\}\*\*")
LINK = re.compile(r"\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\([^)\n]+\.md\)")


def database(root):
    db = edit_database(root)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS torah_translations (
            parasha TEXT NOT NULL, item TEXT NOT NULL, markdown TEXT NOT NULL,
            approved INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL,
            prompt_hash TEXT NOT NULL, source_hash TEXT NOT NULL, warnings TEXT NOT NULL,
            PRIMARY KEY (parasha, item));
        CREATE TABLE IF NOT EXISTS torah_jobs (
            parasha TEXT PRIMARY KEY, state TEXT NOT NULL, done INTEGER NOT NULL,
            total INTEGER NOT NULL, error TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS torah_failures (
            parasha TEXT NOT NULL, item TEXT NOT NULL, error TEXT NOT NULL,
            PRIMARY KEY (parasha, item));
        CREATE TABLE IF NOT EXISTS torah_publication (
            parasha TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK (mode IN ('traditional', 'ai')));
        CREATE TABLE IF NOT EXISTS torah_names (
            hebrew TEXT PRIMARY KEY, canonical TEXT NOT NULL,
            selected TEXT NOT NULL, context_hebrew TEXT NOT NULL, context_hungarian TEXT NOT NULL);
    """)
    return db


def strip_frontmatter(text):
    return re.sub(r"\A---\r?\n[\s\S]*?\r?\n---\r?\n", "", text)


def hebrew_number(text):
    values = dict(zip("אבגדהוזחטיכלמנסעפצקרשת", (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400)))
    text = text.replace("׳", "").replace("״", "").replace("'", "").replace('"', "")
    return sum(values.get(char, 0) for char in text)


def source_verses(parasha, overrides):
    """Return original row structure and reject ambiguous verse alignments."""
    he = strip_frontmatter((parasha / "HE.md").read_text(encoding="utf-8")).splitlines()
    hu = strip_frontmatter((parasha / "HU.md").read_text(encoding="utf-8")).splitlines()
    chapter = 0
    verses = []
    issues = []
    for index in range(max(len(he), len(hu))):
        h = he[index] if index < len(he) else ""
        t = hu[index] if index < len(hu) else ""
        heading = re.match(r"^# (\d+)\. fejezet", t)
        if heading:
            chapter = int(heading[1])
        hm, tm = list(HE_MARKER.finditer(h)), list(HU_MARKER.finditer(t))
        if not hm and not tm:
            continue
        hnums = [hebrew_number(m.group(1)) for m in hm]
        tnums = [int(m.group(1)) for m in tm]
        valid = chapter > 0 and hnums == tnums and len(set(tnums)) == len(tnums)
        if not valid:
            issues.append({"line": index + 1, "chapter": chapter, "hebrew": hnums, "hungarian": tnums})
        for i, marker in enumerate(tm):
            item = f"{chapter}:{marker.group(1)}"
            end = tm[i + 1].start() if i + 1 < len(tm) else len(t)
            traditional = overrides.get(item, t[marker.end():end].strip())
            original = ""
            if valid:
                hend = hm[i + 1].start() if i + 1 < len(hm) else len(h)
                original = h[hm[i].end():hend].strip()
            verses.append({"ref": item, "hebrew": original, "traditional": traditional,
                           "row": index, "order": len(verses), "issue": not valid or not original})
    refs = [v["ref"] for v in verses]
    if len(set(refs)) != len(refs):
        raise ValueError("A forrás ismétlődő versszámokat tartalmaz.")
    return verses, issues


def load_source(root, parasha, db):
    key = str(parasha.relative_to(root))
    rows = db.execute("SELECT item, value FROM edits WHERE parasha=? AND kind='verse'", (key,)).fetchall()
    return source_verses(parasha, {item: json.loads(value)["markdown"] for item, value in rows})


def translation_rows(db, key):
    return {row[0]: {"markdown": row[1], "approved": bool(row[2]), "model": row[3],
                     "prompt_hash": row[4], "source_hash": row[5], "warnings": json.loads(row[6])}
            for row in db.execute("SELECT item,markdown,approved,model,prompt_hash,source_hash,warnings "
                                  "FROM torah_translations WHERE parasha=?", (key,))}


def make_revision(row):
    return revision(row)


def name_rules(db):
    return [dict(zip(("hebrew", "canonical", "selected", "context_hebrew", "context_hungarian"), row))
            for row in db.execute("SELECT hebrew,canonical,selected,context_hebrew,context_hungarian "
                                  "FROM torah_names ORDER BY hebrew")]


def source_fingerprint(source):
    return revision({"hebrew": source["hebrew"], "traditional": source["traditional"]})


def is_current(source, row):
    return not source["issue"] and source_fingerprint(source) == row["source_hash"]


def publication_mode(db, key):
    row = db.execute("SELECT mode FROM torah_publication WHERE parasha=?", (key,)).fetchone()
    return row[0] if row else "traditional"


def validate_markdown(text):
    if not isinstance(text, str) or not text.strip() or "\n" in text or "\r" in text or "\x00" in text:
        raise ValueError("A fordítás egyetlen nem üres sor lehet.")
    if len(text) > 100_000 or HU_MARKER.search(text):
        raise ValueError("A fordítás túl hosszú vagy versszámot tartalmaz.")
    if text.count("**") % 2:
        raise ValueError("A félkövér Markdown jelölés nincs lezárva.")
    return text.strip()


def validate_result(data, batch):
    if not isinstance(data, dict) or not isinstance(data.get("verses"), list):
        raise ValueError("A modell válasza nem tartalmaz verslistát.")
    result = data["verses"]
    if any(not isinstance(row, dict) for row in result) or [r.get("ref") for r in result] != [v["ref"] for v in batch]:
        raise ValueError("A modell válaszában hiányzó, ismétlődő vagy váratlan vers szerepel.")
    output = []
    for source, row in zip(batch, result):
        text = validate_markdown(row.get("markdown"))
        if sorted(LINK.findall(text)) != sorted(LINK.findall(source["traditional"])):
            raise ValueError(f"{source['ref']}: a kommentárhivatkozások megváltoztak.")
        warnings = []
        if text.count("**") != source["traditional"].count("**"):
            warnings.append("A félkövér kiemelések száma eltér az eredetitől.")
        output.append((source, text, warnings))
    return output


def batches(verses):
    batch = []
    size = 0
    for verse in verses:
        length = len(verse["hebrew"]) + sum(map(len, LINK.findall(verse["traditional"])))
        if length > MAX_BATCH_CHARS:
            raise ValueError(f"{verse['ref']}: a vers túl hosszú a fordításhoz.")
        if batch and (verse["order"] != batch[-1]["order"] + 1 or len(batch) >= MAX_BATCH or size + length > MAX_BATCH_CHARS or
                      (verse["row"] != batch[-1]["row"] and len(batch) >= 10)):
            yield batch
            batch, size = [], 0
        batch.append(verse)
        size += length
    if batch:
        yield batch


class Setting(BaseModel):
    mode: str


class Start(BaseModel):
    overwrite: bool = False
    refs: list[str] | None = Field(default=None, max_length=1000)


class Save(BaseModel):
    revision: str = Field(min_length=64, max_length=64)
    markdown: str


class Approval(BaseModel):
    revision: str = Field(min_length=64, max_length=64)
    approved: bool


@router.get("/admin/torah-translations")
def overview(_: None = Depends(require_admin)):
    try:
        root = content_path().resolve()
        with closing(database(root)) as db:
            entries = []
            for book in sorted(root.iterdir()):
                if not book.is_dir() or book.name.startswith("."):
                    continue
                for parasha in sorted(book.iterdir()):
                    if not parasha.is_dir() or parasha.name.startswith(".") or not (parasha / "HE.md").is_file() or not (parasha / "HU.md").is_file():
                        continue
                    slug = normalize_name(parasha.name).replace(" ", "-")
                    key = str(parasha.relative_to(root))
                    try:
                        verses, issues = load_source(root, parasha, db)
                        rows = translation_rows(db, key)
                        refs = {v["ref"] for v in verses}
                        entries.append({"book": book.name, "name": parasha.name, "slug": slug,
                                        "mode": publication_mode(db, key),
                                        "total": len(verses), "translated": len(refs & rows.keys()),
                                        "available": sum(1 for v in verses if v["ref"] in rows
                                                         and is_current(v, rows[v["ref"]])),
                                        "approved": sum(1 for v in verses if v["ref"] in rows
                                                        and rows[v["ref"]]["approved"] and is_current(v, rows[v["ref"]])),
                                        "issues": len(issues)})
                    except (OSError, ValueError, sqlite3.Error):
                        log.exception("Could not inspect %s", key)
                        entries.append({"book": book.name, "name": parasha.name, "slug": slug,
                                        "mode": publication_mode(db, key),
                                        "total": 0, "translated": 0, "available": 0, "approved": 0, "issues": 1,
                                        "error": "A forrás nem olvasható."})
        return {"parashot": entries}
    except (OSError, ValueError, sqlite3.Error) as exc:
        log.exception("Could not load translation overview")
        raise HTTPException(503, "A fordítások áttekintése nem tölthető be.") from exc


@router.put("/admin/torah-translations/{slug}/mode")
def set_mode(slug: str, setting: Setting, _: None = Depends(require_admin)):
    if setting.mode not in ("traditional", "ai"):
        raise HTTPException(422, "Ismeretlen fordítási mód.")
    root, parasha = parasha_for_slug(slug)
    with closing(database(root)) as db, db:
        db.execute("INSERT OR REPLACE INTO torah_publication (parasha, mode) VALUES (?, ?)",
                   (str(parasha.relative_to(root)), setting.mode))
    return {"mode": setting.mode}


@router.get("/torah-translations/{slug}")
def public_translation(slug: str):
    root, parasha = parasha_for_slug(slug)
    with closing(database(root)) as db:
        key = str(parasha.relative_to(root))
        mode = publication_mode(db, key)
        rows = translation_rows(db, key) if mode == "ai" else {}
        source, _ = load_source(root, parasha, db) if mode == "ai" else ([], [])
    return {"mode": mode, "verses": {v["ref"]: rows[v["ref"]]["markdown"] for v in source
                                      if v["ref"] in rows and is_current(v, rows[v["ref"]])}}


@router.get("/admin/torah-translations/{slug}")
def detail(slug: str, _: None = Depends(require_admin)):
    root, parasha = parasha_for_slug(slug)
    with closing(database(root)) as db:
        verses, issues = load_source(root, parasha, db)
        key = str(parasha.relative_to(root))
        mode = publication_mode(db, key)
        rows = translation_rows(db, key)
        failures = dict(db.execute("SELECT item,error FROM torah_failures WHERE parasha=?", (key,)))
        job = db.execute("SELECT state,done,total,error FROM torah_jobs WHERE parasha=?", (key,)).fetchone()
    return {"mode": mode, "verses": [{**v, "translation": rows.get(v["ref"]),
                        "stale": bool(v["ref"] in rows and not is_current(v, rows[v["ref"]])),
                        "failure": failures.get(v["ref"]),
                        "revision": make_revision(rows[v["ref"]]) if v["ref"] in rows else None}
                       for v in verses], "issues": issues,
            "job": dict(zip(("state", "done", "total", "error"), job)) if job else None}


@router.get("/admin/torah-translations/{slug}/{item}")
def get_translation(slug: str, item: str, _: None = Depends(require_admin)):
    root, parasha = parasha_for_slug(slug)
    with closing(database(root)) as db:
        row = translation_rows(db, str(parasha.relative_to(root))).get(item)
    if not row:
        raise HTTPException(404, "Nincs ilyen AI-fordítás.")
    return {"markdown": row["markdown"], "revision": make_revision(row)}


@router.put("/admin/torah-translations/{slug}/{item}")
def save_translation(slug: str, item: str, edit: Save, _: None = Depends(require_admin)):
    try:
        markdown = validate_markdown(edit.markdown)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    root, parasha = parasha_for_slug(slug)
    key = str(parasha.relative_to(root))
    with closing(database(root)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = translation_rows(db, key).get(item)
        if not row:
            raise HTTPException(404, "Nincs ilyen AI-fordítás.")
        if make_revision(row) != edit.revision:
            raise HTTPException(409, "A fordítás időközben megváltozott; másold ki a módosítást és töltsd újra.")
        db.execute("UPDATE torah_translations SET markdown=?, approved=0 WHERE parasha=? AND item=?",
                   (markdown, key, item))
    return {"ok": True}


@router.put("/admin/torah-translations/{slug}/{item}/approval")
def approve(slug: str, item: str, approval: Approval, _: None = Depends(require_admin)):
    root, parasha = parasha_for_slug(slug)
    key = str(parasha.relative_to(root))
    with closing(database(root)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        verses, _ = load_source(root, parasha, db)
        source = next((v for v in verses if v["ref"] == item), None)
        row = translation_rows(db, key).get(item)
        if not row or not source:
            raise HTTPException(404, "Nincs ilyen AI-fordítás.")
        if make_revision(row) != approval.revision:
            raise HTTPException(409, "A fordítás időközben megváltozott; töltsd újra.")
        if approval.approved and not is_current(source, row):
            raise HTTPException(409, "A forrás megváltozott vagy a versjelölése nem egyértelmű; új fordítás szükséges.")
        db.execute("UPDATE torah_translations SET approved=? WHERE parasha=? AND item=?",
                   (int(approval.approved), key, item))
    return {"ok": True}


def interrupt_jobs():
    root = content_path().resolve()
    with closing(database(root)) as db, db:
        db.execute("UPDATE torah_jobs SET state='interrupted', error=? WHERE state IN ('queued','running')",
                   ("A szerver újraindult; indítsd újra a hiányzó versek fordítását.",))


async def run_job(root, parasha, key, all_verses, targets, existing, prompt):
    try:
        async with slots:
            with closing(database(root)) as db, db:
                db.execute("UPDATE torah_jobs SET state='running' WHERE parasha=?", (key,))
            prompt_hash = hashlib.sha256(prompt.encode()).hexdigest()
            errors = []
            done = 0
            for batch in batches(targets):
                refs = [v["ref"] for v in batch]
                try:
                    first = all_verses.index(batch[0])
                    last = all_verses.index(batch[-1])
                    context = [v for v in (all_verses[first - 1:first] + all_verses[last + 1:last + 2]) if v["hebrew"]]
                    request = {"verses": [{"ref": v["ref"], "hebrew": v["hebrew"],
                                           "formatting": {
                                               "links": LINK.findall(v["traditional"]),
                                               "emphasis_count": v["traditional"].count("**") // 2,
                                           }} for v in batch],
                               "context": [{"ref": v["ref"], "hebrew": v["hebrew"]} for v in context]}
                    with closing(database(root)) as db:
                        names = name_rules(db)
                    if names:
                        request["name_rules"] = [
                            {key: name[key] for key in ("hebrew", "canonical", "selected", "context_hebrew")}
                            for name in names
                        ]
                    response = await llm.complete(llm.resolve(MODEL), prompt,
                                                  json.dumps(request, ensure_ascii=False), max_tokens=8000)
                    if response.error or response.truncated:
                        raise ValueError(response.error or "A modell válasza csonkolódott.")
                    translated = validate_result(json.loads(response.text), batch)
                    with closing(database(root)) as db, db:
                        db.execute("BEGIN IMMEDIATE")
                        current_source, _ = load_source(root, parasha, db)
                        source_by_ref = {v["ref"]: v for v in current_source}
                        current = translation_rows(db, key)
                        if name_rules(db) != names:
                            raise ValueError("A névszabályok időközben megváltoztak; indítsd újra a fordítást.")
                        for source, text, warnings in translated:
                            ref = source["ref"]
                            if source_by_ref.get(ref) != source or current.get(ref) != existing.get(ref):
                                message = "A forrás vagy a fordítás időközben megváltozott."
                                errors.append(f"{ref}: {message}")
                                db.execute("INSERT OR REPLACE INTO torah_failures VALUES (?,?,?)", (key, ref, message))
                                continue
                            fingerprint = source_fingerprint(source)
                            db.execute("INSERT OR REPLACE INTO torah_translations VALUES (?,?,?,?,?,?,?,?)",
                                       (key, ref, text, 0, MODEL, prompt_hash, fingerprint,
                                        json.dumps(warnings, ensure_ascii=False)))
                            db.execute("DELETE FROM torah_failures WHERE parasha=? AND item=?", (key, ref))
                            done += 1
                        db.execute("UPDATE torah_jobs SET done=?,error=? WHERE parasha=?",
                                   (done, "\n".join(errors), key))
                except (ValueError, TypeError, json.JSONDecodeError, OSError, sqlite3.Error) as exc:
                    log.exception("Translation batch failed for %s: %s", key, refs)
                    errors.append(f"{refs[0]}–{refs[-1]}: {exc}")
                    with closing(database(root)) as db, db:
                        db.executemany("INSERT OR REPLACE INTO torah_failures VALUES (?,?,?)",
                                       [(key, ref, str(exc)) for ref in refs])
                        db.execute("UPDATE torah_jobs SET error=? WHERE parasha=?", ("\n".join(errors), key))
            with closing(database(root)) as db, db:
                db.execute("UPDATE torah_jobs SET state=?,done=?,error=? WHERE parasha=?",
                           ("error" if errors else "done", done, "\n".join(errors), key))
    except Exception:
        log.exception("Translation job failed for %s", key)
        with closing(database(root)) as db, db:
            db.execute("UPDATE torah_jobs SET state='error',error=? WHERE parasha=?",
                       ("A fordítási folyamat megszakadt; ellenőrizd a szervernaplót.", key))


@router.post("/admin/torah-translations/{slug}/generate")
async def generate(slug: str, options: Start, _: None = Depends(require_admin)):
    root, parasha = parasha_for_slug(slug)
    key = str(parasha.relative_to(root))
    try:
        prompt = PROMPT.read_text(encoding="utf-8")
        llm.resolve(MODEL)
    except (OSError, ValueError) as exc:
        log.exception("Translation configuration error")
        raise HTTPException(503, "A fordítási prompt vagy modell nem érhető el.") from exc
    with closing(database(root)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        job = db.execute("SELECT state FROM torah_jobs WHERE parasha=?", (key,)).fetchone()
        if job and job[0] in ("queued", "running"):
            raise HTTPException(409, "Ehhez a hetiszakaszhoz már fut fordítás.")
        verses, issues = load_source(root, parasha, db)
        existing = translation_rows(db, key)
        refs = options.refs
        if refs is not None and (not refs or len(set(refs)) != len(refs) or
                                 not set(refs).issubset({v["ref"] for v in verses})):
            raise HTTPException(422, "Érvénytelen verskijelölés.")
        targets = [v for v in verses if not v["issue"] and (refs is None or v["ref"] in refs)
                   and (options.overwrite or v["ref"] not in existing)]
        if not targets:
            raise HTTPException(422, "Nincs fordítható hiányzó vers; ellenőrizd a forráseltéréseket.")
        try:
            list(batches(targets))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        db.executemany("DELETE FROM torah_failures WHERE parasha=? AND item=?",
                       [(key, verse["ref"]) for verse in targets])
        db.execute("INSERT OR REPLACE INTO torah_jobs VALUES (?, 'queued', 0, ?, '')", (key, len(targets)))
    asyncio.create_task(run_job(root, parasha, key, verses, targets, existing, prompt))
    return {"queued": len(targets), "issues": len(issues)}

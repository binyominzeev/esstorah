"""Backend a pászuk kérdés-térképhez (meforshim) — a VPS-en fut, az nginx a /api/ alatt proxyzza.

GET  /api/map/{ref}          -> állapot: none | queued | running | done | error (+ progress, stage)
POST /api/map/{ref}          -> elindítja a generálást (ha már kész vagy fut, nem csinál semmit)
POST /api/map/{ref}/refresh  -> kész térkép újragenerálása (új értékelések, prompt); a letöltött adatot újrahasznosítja
GET  /api/maps               -> a már elkészült versek listája (a szöveg kiemeléséhez)
GET  /api/map/{ref}/html     -> a kész, önálló HTML (iframe-be tölthető)

A {ref} alakja: Genesis.17.17, vagy Talmud-szakasznál Berakhot.2a.3 (Rosh_Hashanah.2a.3 stb.). A kész eredmények a meforshim/out/ alatt maradnak (gyorsítótár).
Indítás az api/ mappából: uvicorn server:app --host 127.0.0.1 --port 8001
"""
import asyncio
import os
import re
import sys
import time
import traceback
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from auth_bookmarks import router as auth_bookmarks_router
from commentary_upload import router as commentary_upload_router

ROOT = Path(__file__).resolve().parent.parent
MEFORSHIM = ROOT / "meforshim"
OUT = Path(os.environ.get("MEFORSHIM_OUT", MEFORSHIM / "out")).resolve()
MAX_PARALLEL = int(os.environ.get("MAX_PARALLEL_JOBS", "2"))
MAX_NEW_PER_DAY = int(os.environ.get("MAX_NEW_PER_DAY", "200"))
ALLOWED_ORIGINS = os.environ.get("ALLOWED_ORIGINS", "")

sys.path.insert(0, str(MEFORSHIM))
import sefaria  # noqa: E402

app = FastAPI(title="mytorah meforshim API", docs_url=None, redoc_url=None)
app.include_router(auth_bookmarks_router, prefix="/api")
app.include_router(commentary_upload_router, prefix="/api")
if ALLOWED_ORIGINS:
    from fastapi.middleware.cors import CORSMiddleware
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[origin.strip() for origin in ALLOWED_ORIGINS.split(",") if origin.strip()],
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

jobs: dict[str, dict] = {}
started: list[float] = []
sem: asyncio.Semaphore | None = None


def parse(ref: str) -> tuple[str, str]:
    """-> ('Genesis.17.17', 'Genesis 17:17'); 404, ha nem Tóra-vers vagy Bavli-szakasz."""
    try:
        book, ch, v = sefaria.parse_ref(ref)
    except (SystemExit, Exception):
        raise HTTPException(404, "Ismeretlen vers")
    return f"{book}.{ch}.{v}", f"{book} {ch}:{v}"


from source_reader import SOURCE_LINK_SCRIPT, router as source_reader_router  # noqa: E402
app.include_router(source_reader_router(OUT, parse))
from torah_translation import interrupt_jobs, router as torah_translation_router  # noqa: E402
app.include_router(torah_translation_router, prefix="/api")
from torah_names import interrupt_jobs as interrupt_name_jobs, router as torah_names_router  # noqa: E402
app.include_router(torah_names_router, prefix="/api")


# Dark site theme (see app/globals.css), injected into the map page when it is served.
# --font-* are provided by the embedding page (components/QuestionMap.tsx); the fallbacks are for standalone use.
THEME = """<style>
:root{--bg:transparent;--card:transparent;--fg:#e8e2d2;--mut:#a6a693;--line:#2b2f3c;--acc:#e0bc63;--ok:#7fbf8f;--warn:#e0a458;--chip:rgba(255,255,255,.06)}
html{font-size:14px}
body{font:14px/1.5 var(--font-body,Georgia,serif);color:var(--fg);background:transparent}
header{display:none}
main{padding:0}
.card{border:0;padding:0;margin:0}
.bar{gap:8px;margin:0 0 10px;font:12.5px var(--font-ui,system-ui,sans-serif);color:var(--mut)}
select,input[type=search],button{font:12.5px var(--font-ui,system-ui,sans-serif);padding:4px 9px;border:1px solid #8a7038;border-radius:7px;background:transparent;color:var(--acc)}
input[type=search]{color:var(--fg);border-color:var(--line);flex:1;min-width:90px}
input[type=search]::placeholder{color:var(--mut)}
button:hover{border-color:#c9a24b}
summary{padding:3px 5px}
summary:hover{background:rgba(255,255,255,.04)}
.l1>summary{font-size:14.5px;font-weight:600;color:var(--acc)}
.l2{margin-left:14px}.flat>.l2{margin-left:0}.l2>summary{font-size:14px;font-weight:500}
.l3{margin-left:30px;border-left:2px solid #8a7038;font-size:13.5px;color:var(--fg)}
.n,.tag{font:11px var(--font-ui,system-ui,sans-serif);color:var(--mut)}
.who{color:var(--acc);font-weight:600}
.quote{direction:auto;font-family:var(--font-hebrew-text,var(--font-hebrew,serif));font-size:14px}
.hl{background:rgba(201,162,75,.25)}
::selection{background:#c9a24b;color:#14161d}
</style>"""


def html_path(dot: str) -> Path:
    return OUT / dot / "kerdes-terkep.html"


def build_html(dot: str) -> bool:
    import importlib
    import viewer
    try:
        importlib.reload(viewer)  # a viewer.py módosítása újraindítás nélkül is érvényesül
        return bool(viewer.build(str(OUT / dot)))
    except Exception:
        traceback.print_exc()
        return False


def load_html(dot: str) -> str | None:
    """A kész oldal szövege; ha hiányzik vagy régebbi a viewer.py-nál / az eredménynél, újraépíti. Hiba esetén None."""
    path = html_path(dot)
    try:
        results = list((OUT / dot).glob("result-*.json"))
        if results:
            newest = max(f.stat().st_mtime for f in [*results, MEFORSHIM / "viewer.py"])
            if not path.exists() or path.stat().st_mtime < newest:
                build_html(dot)
        return path.read_text(encoding="utf-8")
    except Exception:
        traceback.print_exc()
        return None


async def run_cmd(args: list[str], on_line) -> int:
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-u", *args, cwd=MEFORSHIM,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    async for raw in proc.stdout:
        on_line(raw.decode("utf-8", "replace").rstrip())
    return await proc.wait()


async def run_job(dot: str, human: str) -> None:
    job = jobs[dot]
    async with sem:
        job.update(state="running", stage="Letöltés a Sefariáról", progress=3)
        total, done = 0, 0
        tail: list[str] = []

        def on_line(line: str) -> None:
            nonlocal total, done
            tail.append(line)
            del tail[:-15]
            if m := re.match(r"Tisztítás: (\d+) (?:forrás|magyarázó)", line):
                total = int(m.group(1))
                job.update(stage=f"Kinyerés: 0/{total} magyarázó", progress=10)
            elif total and re.match(r"  .+: \d+ kérdés, \d+ utalás", line):
                done += 1
                job.update(stage=f"Kinyerés: {done}/{total} magyarázó",
                           progress=10 + int(60 * min(done, total) / total))
            elif line.startswith("Összevonás"):
                job.update(stage="Kérdések összevonása", progress=75)
            elif line.startswith("Kész:"):
                job.update(stage="HTML készítése", progress=95)

        try:
            code = await run_cmd(["pipeline.py", human, "--out", str(OUT)], on_line)
            if code == 0 and build_html(dot):
                job.update(state="done", stage="Kész", progress=100)
            else:
                msg = next((l for l in reversed(tail) if "Nincs kommentár" in l), None)
                job.update(state="error", error=msg or "A generálás nem sikerült.")
                print("\n".join(tail), file=sys.stderr)
        except Exception as e:
            print(f"job {dot} failed: {e!r}", file=sys.stderr)
            job.update(state="error", error="A generálás nem sikerült.")


def status(dot: str) -> dict:
    job = jobs.get(dot)
    if job and job["state"] in ("queued", "running"):
        return dict(job)
    if load_html(dot) is not None:
        return {"state": "done", "stage": "Kész", "progress": 100}
    if job:
        return dict(job)
    return {"state": "none", "progress": 0}


@app.on_event("startup")
async def _startup() -> None:
    global sem
    sem = asyncio.Semaphore(MAX_PARALLEL)
    try:
        interrupt_jobs()
        interrupt_name_jobs()
    except (OSError, ValueError):
        traceback.print_exc()


@app.get("/api/maps")
async def list_done():
    """Minden vers, aminek már kész a térképe — a mappák szkennelése, így mindig friss."""
    done = sorted(p.parent.name for p in OUT.glob("*/kerdes-terkep.html")
                  if re.fullmatch(r"\w+\.\d+[ab]?\.\d+", p.parent.name))
    return {"done": done}


@app.get("/api/map/{ref}")
async def get_status(ref: str):
    return status(parse(ref)[0])


@app.post("/api/map/{ref}")
async def start(ref: str):
    dot, human = parse(ref)
    st = status(dot)
    if st["state"] != "none" and st["state"] != "error":
        return st
    now = time.time()
    started[:] = [t for t in started if now - t < 86400]
    if len(started) >= MAX_NEW_PER_DAY:
        raise HTTPException(429, "A napi generálási keret elfogyott, próbáld holnap.")
    started.append(now)
    jobs[dot] = {"state": "queued", "stage": "Sorban áll", "progress": 0}
    asyncio.create_task(run_job(dot, human))
    return jobs[dot]


@app.post("/api/map/{ref}/refresh")
async def refresh(ref: str):
    dot, human = parse(ref)
    st = status(dot)
    if st["state"] in ("queued", "running"):
        return st
    now = time.time()
    started[:] = [t for t in started if now - t < 86400]
    if len(started) >= MAX_NEW_PER_DAY:
        raise HTTPException(429, "A napi generálási keret elfogyott, próbáld holnap.")
    started.append(now)
    jobs[dot] = {"state": "queued", "stage": "Sorban áll", "progress": 0}
    asyncio.create_task(run_job(dot, human))
    return jobs[dot]


@app.get("/api/map/{ref}/html")
async def get_html(ref: str):
    dot, _ = parse(ref)
    page = load_html(dot) if dot not in jobs or jobs[dot]["state"] not in ("queued", "running") else None
    if page is None:
        raise HTTPException(404, "Még nincs kész")
    from bookmark_frame import BOOKMARK_SCRIPT
    page = page.replace("</head>", THEME + "</head>", 1)
    return HTMLResponse(
        page.replace("</body>", SOURCE_LINK_SCRIPT + BOOKMARK_SCRIPT + "</body>", 1),
        headers={"Content-Security-Policy": "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"},
    )

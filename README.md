# MyTorah

Publish and sync Torah chidushim online using Obsidian.

That's how it looks like now:

![Screenshot from 2025-03-09 17-58-54](https://github.com/user-attachments/assets/7b8bcf96-fe3c-4e2a-a341-720d7735cc94)

This is the Obsidian vault for editing it:

![Screenshot from 2025-03-06 22-51-48](https://github.com/user-attachments/assets/39a42336-28c5-493e-9386-c090e730cb9e)

It can:

- Take original Torah sources and format them into the vault
- Take the commentaries and implement them into the text
- Get them together in a comment sidebar and clickable inner link

## Local development

Copy `.env.local.example` to `.env.local` and point `CONTENT_PATH` at the vault (or a synced
copy of it). Then run:

```bash
npm install
npm run dev
```

## Hebrew text styling

The Hebrew verse text (`.bilingual-table td.he` in [app/globals.css](app/globals.css)) uses three
CSS variables defined in `:root`, so the font, size and line spacing can be tweaked in one place
without touching the rest of the layout:

```css
--hebrew-text-font-family:var(--font-hebrew-text), var(--font-hebrew), serif;
--hebrew-text-font-size:27px;
--hebrew-text-line-height:1.5;
```

`--font-hebrew-text` points at **Taamey Frank CLM**, self-hosted from `public/fonts/taamey-frank/`
and loaded via `next/font/local` in [app/layout.tsx](app/layout.tsx). Because it's bundled with the
app (not relied upon as a system font), it renders correctly for every visitor even if Taamey Frank
isn't installed on their device. The font files are GPLv2-licensed (Culmus project).

Open http://localhost:3000. Deep verse links like `/Softim/17/14` and chapter links like
`/Softim/17` won't resolve to a distinct route in dev mode (there's only one page per parasha,
`/Softim`) — use `npm run build` + a static server with the nginx rewrite (see below) to test
those, or just open `/Softim` and click a verse.

The home page uses the visitor's local date and Hebcal's diaspora schedule to open the
portion for the coming Shabbat; the week changes on Saturday at midnight, not at sunset.
If a holiday replaces the weekly reading, it opens the next
regular portion. For a double portion it opens the first part; the second is in the
sidebar. If the first part is unavailable, the page reports this instead of redirecting.
This runs in the browser, needs JavaScript, and does not require a calendar API request.
The arrows beside the chapter numbers navigate to the preceding or following regular
weekly reading, skipping holiday readings. They open the first part of a double portion;
unavailable destinations are disabled. The links preserve the selected reading's year.
On mobile, the magnifying glass beside the menu searches the current portion's Hungarian
and Hebrew verse text. Hebrew searches also match text with vowel and cantillation marks.

## Commentary import

The right panel has separate tabs for AI questions, commentaries on the selected
verse (including existing Obsidian links), and Rashi's Hebrew text from Sefaria.
Verse numbers with a commentary are underlined. Rashi is fetched in the browser,
so it requires an internet connection.
On the commentary tab, **Összes kommentár mutatása** lists every note for the
parasha, with a linked table of contents; its verse buttons select and scroll
to the corresponding verse.

Import a Markdown file containing numbered level-two headings such as
`## 1. 29:18–20 – Title` into an existing parasha in the vault:

```bash
python3 content-sync/import_commentary.py vajece.md --dry-run
python3 content-sync/import_commentary.py vajece.md
```

The importer reads `CONTENT_PATH` using Next.js's environment loading rules
(the same configuration used by the app). It defaults to production mode, like
`next build`; set `NODE_ENV=development` to use the `next dev` environment.
Literal paths are read directly; variable expansion or complex `.env` syntax
requires Node.js and the installed Next.js dependencies.
It finds the parasha from a
`Hetiszakasz: Vájecé` line, or from the filename if that line is absent,
ignoring accents and case. If necessary use `--parasha 'Vájécé'` to specify
the name, or pass the parasha directory as the second positional argument.

Each numbered section becomes a separate `perusim/<source>-<number>.md` note.
References in the heading, including same-chapter ranges, are expanded and
checked against the parasha. A heading without a reference inherits all of the
preceding section's references; the first section must specify a reference.
Use `--map 'NUMBER=29:1,29:3-4'` to supply or override references. Invalid
references stop the import.
The introduction and unnumbered closing sections are not imported. Existing
files are never overwritten. The notes use `mytorah-verses` frontmatter and
are picked up by the normal Markdown content sync; rebuild the static site
after syncing. Imported notes do not modify the Torah text.

Members of the Pocket ID `admins` group can also use **Feltöltés** in the
sidebar to preview, select and edit Markdown sections before uploading. The
uploaded notes appear immediately and are stored on the server, not synced
back to the local vault. Configuration and backup details:
[api/README.md](api/README.md#admin-commentary-upload).

Admins can also click a Hungarian verse to edit it in place, or click a
commentary in the **Kommentárok** tab to edit its title and body. Both accept
Markdown; verse text and commentary titles are limited to one line. Verse
numbers and links retain their usual navigation behavior.
The saved edits are visible immediately and survive builds and vault uploads,
but are not written back to the local vault.

## AI Torah translation

Admins can open **Fordítások** in the sidebar to see progress by portion and
verse, generate missing translations and inspect errors. The traditional text
and its edits remain separate. The reader always shows the published translation;
admins can edit the visible verse in place.

The public setting defaults to **Hagyományos** for every portion, including
those previously covered by the old global setting. In **Fordítások**, select
a portion and use **AI-fordítás közzététele** to publish its current AI
translations. Other portions are unaffected. Where an AI translation is missing
or its Hebrew or traditional source has changed, the traditional text remains.
In an AI-published portion, new or edited translations become public without
individual approval; switch that portion back using **Hagyományos fordítás
közzététele**. Both modes are available without a rebuild. If the live API is
unavailable, the static traditional text is shown with an error. The original paragraph layout and verse markers remain in
place. Bold emphasis and commentary links are requested in the translation;
link preservation and Markdown syntax are checked automatically, but the
meaning and placement of emphasis must be reviewed by an admin.

For consistent names, select a single Hungarian or Hebrew name within a verse
and open **Nevek egységesítése**. Enter only the desired Hungarian spelling.
The model identifies the Hebrew name and proposes inflected replacements in
existing AI translations; no list of old spellings is needed. Review the
before/after verses and deselect incorrect suggestions before applying them.
The search examines all existing AI verses, including those where the Hebrew
name is absent but the Hungarian translation names the person. Such suggestions
are flagged and left unchecked for manual review. Maqaf separates Hebrew words.
If the selected name is absent from the Hebrew verse, the model infers its
Hebrew identity and the dialog warns the administrator to verify it.
The matching Hebrew spelling can refer to an unrelated person, place or word;
the model and its Hungarian inflection can also be wrong. Unchanged candidates
and source-alignment problems are listed separately. Names inside links are
not changed automatically. Traditional translations are never changed.

Applying saves the name rule for future AI translations and changes the
selected existing AI verses immediately, including any already published
portions. The dialog lists previous searches and provides conflict-checked
undo of the selected changes and rule; later generated verses are not undone.
An applied search can be reopened under **Korábbi keresések** to see which
suggestions were applied or skipped. These are historical previews. Skipped
suggestions can be reopened without another AI call if their sources, rule
and translations remain unchanged; otherwise a new search is required. With no selected
suggestions, only the rule is saved. Changes to AI verses are visible in the
reader when the portion publishes the AI translation; otherwise its traditional
translation remains visible.
For uncertain or failed candidates in an applied search, use **Bizonytalan
találatok újraellenőrzése AI-val** to review only those verses again. This
uses the provider and may incur costs; the resulting suggestions still require
review and application.
A search continues after closing the dialog, but is interrupted by an
API restart. Searches use the configured AI provider on all existing AI
verses and can take longer and incur higher costs as the corpus grows. If a
translation, source, publication setting or name rule changes meanwhile,
the affected operation may require a new preview; wait for running
translation jobs to finish before applying or undoing.

The translator's editable prompt is [api/torah_translation_prompt.txt](api/torah_translation_prompt.txt).
Edit that file directly to tune style and instructions, preserving the JSON
response contract. Each job reads the file at start; changes affect new jobs,
not previously saved translations. The admin dialog shows the model and a
prefix of the saved prompt hash. The default model is the same `gpt-6-luna`
used by the question-map pipeline; set `TORAH_TRANSLATION_MODEL` in the API
environment to another model registered in `meforshim/llm.py`.

An entire portion can be queued at once, but is processed in smaller batches
of up to 20 verses. Model calls use the configured provider and incur its
normal costs. Failed batches of missing verses can be retried without
overwriting existing translations. To regenerate existing translations,
explicitly select the overwrite option: this also replaces manual edits and,
in AI mode, publishes the new result. A single existing verse can also be
regenerated separately after confirmation.
Source rows with mismatched Hebrew and Hungarian verse markers are reported
and skipped rather than guessed. Correct the source files and rebuild the
static site before translating those rows. If either source or a traditional
edit changes, existing AI translations are marked stale and are not published
until regenerated. See [api/README.md](api/README.md#ai-torah-translation)
for storage, process and backup details.

## Build

Inter, Lora, and Frank Ruhl Libre are bundled in `app/fonts/` from the
[Google Fonts repository](https://github.com/google/fonts), under the SIL Open
Font License included with each family. Builds do not fetch fonts from Google.

```bash
npm run build
```

With `output: 'export'` in `next.config.js`, this produces a static `out/` folder with exactly
**one page per parasha** (`out/Softim.html`) — not one per verse. `/Softim/17/14` is still a real,
bookmarkable, shareable permalink: nginx's `location ~ ^/([^/]+)/\d+(/\d+)?/?$` rule (see
`deploy/nginx.conf.sample`) serves `Softim.html` for it without a redirect, and client-side JS
(`components/ParashaView.tsx`) reads the URL on load to scroll to and highlight the right verse.
This trades "highlighted even with JavaScript disabled" for a build that's two orders of magnitude
smaller (~54 pages instead of thousands) — small text edits no longer touch a big fan-out of files.

## Serve statically with nginx

The frontend needs no Node server or PM2 in production: nginx serves the fully static
`out/` directly, including chapter/verse deep links like
`/Softim/17/14`, which nginx rewrites to the single `Softim.html` page while client-side
JS does the scrolling and verse highlighting. AI maps, login and bookmarks additionally
need the FastAPI backend below. (`next start` is *not* an option here: with
`output: 'export'` there is no Node runtime, trying it fails with `"next start" does not
work with "output: export" configuration`.)

```bash
npm install
npm run build   # produces out/
```

Then adapt the sample server block and enable it:

```bash
sudo cp deploy/nginx.conf.sample /etc/nginx/sites-available/mytorah
sudo $EDITOR /etc/nginx/sites-available/mytorah   # set server_name, and root -> /var/www/mytorah/out
sudo ln -s /etc/nginx/sites-available/mytorah /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

The important parts of the config (see `deploy/nginx.conf.sample`):

- `root /var/www/mytorah/out;` — points at the exported static files
- `location ~ ^/([^/]+)/\d+(/\d+)?/?$ { try_files /$1.html =404; }` — maps `/Softim/17`
  and `/Softim/17/14` onto `Softim.html` **without a redirect**, so the URL stays
  bookmarkable and `components/ParashaView.tsx` can highlight the verse on load
- `try_files $uri $uri.html $uri/ =404;` — extensionless parasha URLs (`/Softim`)
- long-lived cache headers for the content-hashed `/_next/static/` assets

There is no frontend process to restart after a deploy: `npm run build` replaces the
contents of `out/` and nginx serves the new files immediately.

## AI question-map backend (pm2)

The "AI kérdés-válasz kommentár" button in the right panel talks to a small FastAPI backend
(`api/server.py`) that runs the `meforshim` submodule (a git submodule, so clone with
`--recurse-submodules` or run `git submodule update --init`). nginx proxies `/api/` to it
(see `deploy/nginx.conf.sample`). Details: [api/README.md](api/README.md).

One-time setup on the server:

```bash
python3 -m venv venv && venv/bin/pip install -r api/requirements.txt
cp meforshim/.env.example meforshim/.env   # add the LLM API keys
cp api/ecosystem.config.js api/ecosystem.local.config.js
$EDITOR api/ecosystem.local.config.js      # set script -> /abs/path/to/venv/bin/uvicorn
cd api && pm2 start ecosystem.local.config.js
pm2 save
pm2 startup                                # run the sudo command it prints: survives reboots
```

Operations:

```bash
pm2 status
pm2 logs mytorah-api
git pull && git submodule update --init && pm2 restart mytorah-api   # after a code update
```

Notes: do not use `--reload` / pm2 `watch` (a restart kills running generation jobs; finished
results stay on disk in `meforshim/out/` and the cached extraction step is not paid for again).

For Pocket ID login, account registration and persistent per-user AI question/answer
bookmarks, configure the API and Pocket ID client as described in
[api/README.md](api/README.md#pocket-id-and-bookmarks). Logged-in readers can use
the star next to a question or answer and browse their saved items by parasha
under „Könyvjelzőim”.

In Pocket ID, set the **Callback URL** to `https://esstorah.com/` if that is
the frontend's canonical address. Set the API's `OIDC_REDIRECT_URI` to the
exact same value, including the final `/`. The browser uses its current origin,
so redirect `www.esstorah.com` to the canonical domain before login, or use a
separately configured client and API for that origin. For local development,
the callback is `http://localhost:3000/`.

## Deploy

Two independent things need to reach the server:

1. **Vault content** (Markdown notes) — synced over FTP, separate from the code:

   ```bash
   python3 content-sync/sync_content.py
   ```

   This uploads only changed `*.md` files (and `.obsidian/bookmarks.json`) to `CONTENT_FTP_DIR`
   (configured in `config.py`, excluded from Git). Use `--dry-run` to preview changes.

2. **Code** — deployed via git, built in place on the server:

   ```bash
   ssh your-server
   cd /path/to/mytorah
   git pull
   npm install
   npm run build
   ```

   nginx serves the `out/` folder directly (see `deploy/nginx.conf.sample`); there's no separate
   frontend upload or restart. Restart the API when backend code or its environment changes.

It is written together with ChatGPT:

https://chatgpt.com/share/67ca0b33-bbc0-8002-9da7-a5df08bc731c


import asyncio
import json
import os
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

import commentary_upload
import torah_names as names
import torah_translation as translation
from auth_bookmarks import require_admin


class TorahTranslationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.parasha = self.root / "1 Berésit" / "Vájécé"
        self.parasha.mkdir(parents=True)
        (self.parasha / "HU.md").write_text(
            "# 29. fejezet\n**1.** **Régi** [[note|jegyzet]] **2.** Második\n"
            "**4.** Negyedik\n", encoding="utf-8")
        (self.parasha / "HE.md").write_text(
            "---\ncss: value\n---\n# כט\n**{א}** א **{ב}** ב\n"
            "**{ג}** ג **{ד}** ד\n", encoding="utf-8")
        self.key = str(self.parasha.relative_to(self.root))
        for module in (translation, commentary_upload, names):
            p = patch.object(module, "content_path", return_value=self.root)
            p.start()
            self.addCleanup(p.stop)
        self.app = FastAPI()
        self.app.include_router(translation.router, prefix="/api")
        self.app.include_router(names.router, prefix="/api")
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        env = patch.dict(os.environ, {"OIDC_ISSUER": "https://id.example", "OIDC_CLIENT_ID": "client"})
        env.start()
        self.addCleanup(env.stop)
        self.url = "/api/admin/torah-translations/Vajece"

    def admin(self):
        self.app.dependency_overrides[require_admin] = lambda: None

    def source(self):
        with closing(translation.database(self.root)) as db:
            return translation.load_source(self.root, self.parasha, db)

    def generate_direct(self, responses, mutate=None):
        verses, _ = self.source()
        targets = [v for v in verses if not v["issue"]]
        with closing(translation.database(self.root)) as db, db:
            existing = translation.translation_rows(db, self.key)
            db.execute("INSERT OR REPLACE INTO torah_jobs VALUES (?, 'queued', 0, ?, '')", (self.key, len(targets)))
        async def answer(*args, **kwargs):
            if mutate:
                mutate()
            return responses
        with patch.object(translation.llm, "complete", new=AsyncMock(side_effect=answer)):
            asyncio.run(translation.run_job(self.root, self.parasha, self.key, verses, targets, existing, "test prompt"))

    def result(self, verses):
        return SimpleNamespace(text=json.dumps({"verses": verses}, ensure_ascii=False), truncated=False, error=None)

    def valid_result(self):
        return self.result([{"ref": "29:1", "markdown": "**Új** [[note|jegyzet]]"},
                            {"ref": "29:2", "markdown": "Más fordítás"}])

    def test_alignment_and_batch_validation(self):
        verses, issues = self.source()
        self.assertEqual([v["ref"] for v in verses], ["29:1", "29:2", "29:4"])
        self.assertEqual([v["hebrew"] for v in verses[:2]], ["א", "ב"])
        self.assertTrue(verses[2]["issue"])
        self.assertEqual(issues[0]["hebrew"], [3, 4])
        batch = verses[:2]
        good = json.loads(self.valid_result().text)
        self.assertEqual(len(translation.validate_result(good, batch)), 2)
        for bad in (
            {"verses": good["verses"][:1]},
            {"verses": list(reversed(good["verses"]))},
            {"verses": [{"ref": "29:1", "markdown": "**Új**"}, good["verses"][1]]},
            {"verses": [{"ref": "29:1", "markdown": "**Új [[note|jegyzet]]"}, good["verses"][1]]},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                translation.validate_result(bad, batch)
        warning = {"verses": [{"ref": "29:1", "markdown": "Új [[note|jegyzet]]"}, good["verses"][1]]}
        self.assertTrue(translation.validate_result(warning, batch)[0][2])

    def test_admin_only_publication_edit_conflict_and_stale_source(self):
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.admin()
        self.generate_direct(self.valid_result())
        detail = self.client.get(self.url).json()
        verse = detail["verses"][0]
        self.assertFalse(verse["translation"]["approved"])
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"], {})
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "ai"}).status_code, 200)
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"]["29:1"], "**Új** [[note|jegyzet]]")
        current = self.client.get(self.url + "/29:1").json()
        self.assertEqual(self.client.put(self.url + "/29:1", json={**current, "markdown": "**Javított** [[note|jegyzet]]"}).status_code, 200)
        self.assertEqual(self.client.put(self.url + "/29:1", json={"revision": verse["revision"], "markdown": "Elavult"}).status_code, 409)
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"]["29:1"], "**Javított** [[note|jegyzet]]")
        with closing(translation.database(self.root)) as db, db:
            db.execute("INSERT INTO edits VALUES (?,?,?,?)", (self.key, "verse", "29:1", json.dumps({"markdown": "Megváltozott"})))
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"], {"29:2": "Más fordítás"})
        self.assertTrue(self.client.get(self.url).json()["verses"][0]["stale"])
        self.assertEqual(self.client.put(self.url + "/29:1/approval", json={"revision": self.client.get(self.url + "/29:1").json()["revision"], "approved": True}).status_code, 409)

    def test_per_portion_publication_and_legacy_global_settings(self):
        second = self.root / "1 Berésit" / "Noách"
        second.mkdir()
        for filename in ("HE.md", "HU.md"):
            (second / filename).write_text((self.parasha / filename).read_text(encoding="utf-8"), encoding="utf-8")
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "ai"}).status_code, 401)
        self.admin()
        self.generate_direct(self.valid_result())
        with closing(translation.database(self.root)) as db, db:
            db.execute("CREATE TABLE torah_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            db.execute("INSERT INTO torah_settings VALUES ('mode', 'ai_all')")
            db.execute("INSERT INTO torah_translations SELECT ?,item,markdown,approved,model,prompt_hash,source_hash,warnings "
                       "FROM torah_translations WHERE parasha=?", (str(second.relative_to(self.root)), self.key))
        for slug in ("Vajece", "Noach"):
            self.assertEqual(self.client.get(f"/api/torah-translations/{slug}").json(),
                             {"mode": "traditional", "verses": {}})
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "ai_all"}).status_code, 422)
        self.assertEqual(self.client.put("/api/admin/torah-translations/Unknown/mode", json={"mode": "ai"}).status_code, 404)
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "ai"}).status_code, 200)
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json(),
                         {"mode": "ai", "verses": {"29:1": "**Új** [[note|jegyzet]]", "29:2": "Más fordítás"}})
        self.assertEqual(self.client.get("/api/torah-translations/Noach").json(), {"mode": "traditional", "verses": {}})
        summary = next(p for p in self.client.get("/api/admin/torah-translations").json()["parashot"] if p["slug"] == "vajece")
        self.assertEqual((summary["available"], summary["total"]), (2, 3))
        self.assertEqual(summary["mode"], "ai")
        self.assertEqual(self.client.get(self.url).json()["mode"], "ai")
        self.assertEqual(self.client.put("/api/admin/torah-translations/Noach/mode", json={"mode": "ai"}).status_code, 200)
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "traditional"}).status_code, 200)
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json(), {"mode": "traditional", "verses": {}})
        self.assertEqual(self.client.get("/api/torah-translations/Noach").json()["mode"], "ai")

    def test_generation_failure_does_not_save_partial_response(self):
        self.generate_direct(self.result([{"ref": "29:1", "markdown": "fél"}]))
        self.admin()
        detail = self.client.get(self.url).json()
        self.assertEqual(detail["job"]["state"], "error")
        self.assertTrue(detail["verses"][0]["failure"])
        self.assertIsNone(detail["verses"][0]["translation"])
        self.generate_direct(self.valid_result())
        self.assertIsNone(self.client.get(self.url).json()["verses"][0]["failure"])

    def test_concurrent_edit_not_overwritten(self):
        self.generate_direct(self.valid_result())
        def mutate():
            with closing(translation.database(self.root)) as db, db:
                db.execute("UPDATE torah_translations SET markdown='Kézi módosítás' WHERE parasha=? AND item='29:1'", (self.key,))
        self.generate_direct(self.valid_result(), mutate)
        self.admin()
        detail = self.client.get(self.url).json()
        self.assertEqual(detail["verses"][0]["translation"]["markdown"], "Kézi módosítás")
        self.assertTrue(detail["verses"][0]["failure"])
        self.assertEqual(detail["job"]["state"], "error")

    def test_restart_marks_running_jobs_interrupted(self):
        with closing(translation.database(self.root)) as db, db:
            db.execute("INSERT INTO torah_jobs VALUES (?, 'running', 1, 2, '')", (self.key,))
        translation.interrupt_jobs()
        self.admin()
        self.assertEqual(self.client.get(self.url).json()["job"]["state"], "interrupted")

    def test_batch_boundaries_and_async_http_job(self):
        examples = [{"ref": f"1:{i}", "hebrew": "א", "traditional": "régi", "row": i // 5, "order": i}
                    for i in range(1, 44)]
        groups = list(translation.batches(examples))
        self.assertEqual(sum(map(len, groups)), 43)
        self.assertTrue(all(1 <= len(group) <= 20 for group in groups))
        groups_with_gap = list(translation.batches([examples[0], examples[2]]))
        self.assertEqual([len(group) for group in groups_with_gap], [1, 1])
        self.admin()
        mock_model = AsyncMock(return_value=self.valid_result())
        with patch.object(translation.llm, "complete", new=mock_model):
            with TestClient(self.app) as client:
                self.assertEqual(client.put(self.url + "/mode", json={"mode": "ai"}).status_code, 200)
                response = client.post(self.url + "/generate", json={"overwrite": False})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), {"queued": 2, "issues": 1})
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    detail = client.get(self.url).json()
                    if detail["job"]["state"] not in ("queued", "running"):
                        break
                    time.sleep(0.02)
                self.assertEqual(detail["job"]["state"], "done")
                self.assertEqual(detail["job"]["done"], 2)
                self.assertEqual(client.get("/api/torah-translations/Vajece").json()["verses"]["29:2"], "Más fordítás")
                self.assertEqual(client.post(self.url + "/generate", json={}).status_code, 422)
                self.assertEqual(client.post(self.url + "/generate", json={"refs": ["29:99"]}).status_code, 422)
                mock_model.return_value = self.result([{"ref": "29:2", "markdown": "Külön új fordítás"}])
                self.assertEqual(client.post(self.url + "/generate",
                                             json={"overwrite": True, "refs": ["29:2"]}).status_code, 200)
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    detail = client.get(self.url).json()
                    if detail["job"]["state"] not in ("queued", "running"):
                        break
                    time.sleep(0.02)
                self.assertEqual(detail["job"]["state"], "done")
                self.assertEqual(detail["verses"][0]["translation"]["markdown"], "**Új** [[note|jegyzet]]")
                self.assertEqual(detail["verses"][1]["translation"]["markdown"], "Külön új fordítás")

    def name_fixture(self):
        (self.parasha / "HU.md").write_text(
            "# 29. fejezet\n**1.** Júda beszélt **2.** Júdának szólt **3.** Júda vidéke\n",
            encoding="utf-8")
        (self.parasha / "HE.md").write_text(
            "# כט\n**{א}** יְהוּדָה **{ב}** וִיהוּדָה **{ג}** יהודה\n", encoding="utf-8")
        verses, _ = self.source()
        texts = ["**Júda** és [[Júda|Júda]]", "Júdának szólt", "Júda vidéke"]
        with closing(names.database(self.root)) as db, db:
            for verse, text in zip(verses, texts):
                db.execute("INSERT INTO torah_translations VALUES (?,?,?,?,?,?,?,?)",
                           (self.key, verse["ref"], text, 0, "test", "hash",
                            translation.source_fingerprint(verse), "[]"))
            db.execute("INSERT INTO torah_name_jobs VALUES ('test', 'running', 0, 0, '', '')")

    def discover_names(self):
        answers = [
            SimpleNamespace(text=json.dumps({"hebrew": "יהודה"}), truncated=False, error=None),
            self.result([
                {"id": 0, "changes": [{"from": "Júda", "to": "Jehuda"}]},
                {"id": 1, "changes": [{"from": "Júdának", "to": "Jehudának"}]},
                {"id": 2, "changes": []},
            ]),
        ]
        with patch.object(names.llm, "complete", new=AsyncMock(side_effect=answers)):
            asyncio.run(names.find_name_job(self.root, "test", "Vajece", "29:1", "Júda", "Jehuda"))
        with closing(names.database(self.root)) as db:
            state, result = db.execute("SELECT state,result FROM torah_name_jobs WHERE id='test'").fetchone()
        self.assertEqual(state, "done")
        return json.loads(result)

    def test_name_discovery_apply_undo_and_publication(self):
        self.assertEqual(self.client.get("/api/admin/torah-names").status_code, 401)
        self.admin()
        self.name_fixture()
        self.client.put(self.url + "/mode", json={"mode": "ai"})
        result = self.discover_names()
        self.assertEqual(result["hebrew"], "יהודה")
        self.assertEqual([p["after"] for p in result["proposals"]],
                         ["**Jehuda** és [[Júda|Júda]]", "Jehudának szólt"])
        self.assertTrue(all(p["published"] for p in result["proposals"]))
        self.assertEqual([(v["parasha"], v["ref"]) for v in result["unresolved"]], [(self.key, "29:3")])
        response = self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0, 1]})
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/api/admin/torah-names/preview/test").json()
        self.assertEqual(saved["state"], "applied")
        self.assertEqual(saved["applied_ids"], [0, 1])
        self.assertFalse(saved["undone"])
        self.assertEqual(saved["result"]["proposals"][0]["markdown"], "**Júda** és [[Júda|Júda]]")
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"]["29:2"], "Jehudának szólt")
        rule = self.client.get("/api/admin/torah-names").json()["rules"][0]
        self.assertEqual((rule["hebrew"], rule["canonical"], rule["selected"]), ("יהודה", "Jehuda", "Júda"))
        self.assertEqual(self.client.post("/api/admin/torah-names/test/undo").status_code, 200)
        self.assertTrue(self.client.get("/api/admin/torah-names/preview/test").json()["undone"])
        self.assertEqual(self.client.get("/api/torah-translations/Vajece").json()["verses"]["29:2"], "Júdának szólt")
        self.assertEqual(self.client.get("/api/admin/torah-names").json()["rules"], [])

    def test_published_translation_uses_same_name_changes_and_inline_edits(self):
        self.admin()
        self.name_fixture()
        self.discover_names()
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0]}).status_code, 200)
        public_url = "/api/torah-translations/Vajece"
        self.assertEqual(self.client.get(public_url).json(), {"mode": "traditional", "verses": {}})
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "ai"}).status_code, 200)
        self.assertEqual(self.client.get(public_url).json()["verses"]["29:1"], "**Jehuda** és [[Júda|Júda]]")
        current = self.client.get(self.url + "/29:1").json()
        self.assertEqual(self.client.put(self.url + "/29:1", json={**current, "markdown": "**Jehuda** javítva"}).status_code, 200)
        self.assertEqual(self.client.get(public_url).json()["verses"]["29:1"], "**Jehuda** javítva")
        self.assertEqual(self.client.put(self.url + "/mode", json={"mode": "traditional"}).status_code, 200)
        self.assertEqual(self.client.get(public_url).json(), {"mode": "traditional", "verses": {}})

    def test_name_changes_reject_stale_preview_and_unsafe_undo(self):
        self.admin()
        self.name_fixture()
        self.discover_names()
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_translations SET markdown='Új kézi szöveg' WHERE parasha=? AND item='29:2'", (self.key,))
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0]}).status_code, 409)
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_translations SET markdown='Júdának szólt' WHERE parasha=? AND item='29:2'", (self.key,))
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0]}).status_code, 200)
        self.assertEqual(self.client.get("/api/admin/torah-names/preview/test").json()["applied_ids"], [0])
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_translations SET markdown='Kézi javítás' WHERE parasha=? AND item='29:1'", (self.key,))
        self.assertEqual(self.client.post("/api/admin/torah-names/test/undo").status_code, 409)
        with closing(names.database(self.root)) as db:
            self.assertEqual(translation.translation_rows(db, self.key)["29:1"]["markdown"], "Kézi javítás")
            self.assertEqual(translation.name_rules(db)[0]["canonical"], "Jehuda")

    def test_name_rule_is_in_generation_and_concurrent_change_rejects_batch(self):
        with closing(translation.database(self.root)) as db, db:
            db.execute("INSERT INTO torah_names VALUES ('יהודה','Jehuda','Júda','יהודה','Júda')")
        captured = []
        def mutate():
            with closing(translation.database(self.root)) as db, db:
                db.execute("UPDATE torah_names SET canonical='Júda' WHERE hebrew='יהודה'")
        verses, _ = self.source()
        targets = [v for v in verses if not v["issue"]]
        with closing(translation.database(self.root)) as db, db:
            db.execute("INSERT INTO torah_jobs VALUES (?, 'queued', 0, ?, '')", (self.key, len(targets)))
        async def answer(model, system, request, **kwargs):
            captured.append(json.loads(request))
            mutate()
            return self.valid_result()
        with patch.object(translation.llm, "complete", new=AsyncMock(side_effect=answer)):
            asyncio.run(translation.run_job(self.root, self.parasha, self.key, verses, targets, {}, "prompt"))
        self.assertNotIn("traditional", captured[0]["verses"][0])
        self.assertEqual(captured[0]["verses"][0]["formatting"],
                         {"links": ["[[note|jegyzet]]"], "emphasis_count": 1})
        self.assertEqual(captured[0]["verses"][1]["formatting"], {"links": [], "emphasis_count": 0})
        self.assertEqual(captured[0]["name_rules"], [{"hebrew": "יהודה", "canonical": "Jehuda",
                                                       "selected": "Júda", "context_hebrew": "יהודה"}])
        self.assertNotIn("context_hungarian", captured[0]["name_rules"][0])
        with closing(translation.database(self.root)) as db:
            self.assertEqual(translation.translation_rows(db, self.key), {})
            self.assertEqual(db.execute("SELECT state FROM torah_jobs WHERE parasha=?", (self.key,)).fetchone()[0], "error")

    def test_name_rule_only_save_has_no_applied_verses(self):
        self.admin()
        self.name_fixture()
        self.discover_names()
        response = self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": []})
        self.assertEqual(response.json()["count"], 0)
        saved = self.client.get("/api/admin/torah-names/preview/test").json()
        self.assertEqual(saved["state"], "applied")
        self.assertEqual(saved["applied_ids"], [])
        self.assertEqual(len(saved["result"]["proposals"]), 2)
        with closing(names.database(self.root)) as db:
            self.assertEqual(translation.translation_rows(db, self.key)["29:1"]["markdown"], "**Júda** és [[Júda|Júda]]")
        restored = self.client.post("/api/admin/torah-names/preview/test/remaining")
        self.assertEqual(restored.status_code, 200, restored.text)
        new_id = restored.json()["id"]
        preview = self.client.get(f"/api/admin/torah-names/preview/{new_id}").json()
        self.assertEqual([p["id"] for p in preview["result"]["proposals"]], [0, 1])
        self.assertEqual(self.client.post(f"/api/admin/torah-names/preview/{new_id}/apply", json={"ids": [0]}).status_code, 200)
        with closing(names.database(self.root)) as db:
            self.assertEqual(translation.translation_rows(db, self.key)["29:1"]["markdown"], "**Jehuda** és [[Júda|Júda]]")

    def test_remaining_preview_checks_changes_and_keeps_original_applied_verses_out(self):
        self.admin()
        self.name_fixture()
        self.discover_names()
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0]}).status_code, 200)
        response = self.client.post("/api/admin/torah-names/preview/test/remaining")
        self.assertEqual(response.status_code, 200, response.text)
        preview = self.client.get(f"/api/admin/torah-names/preview/{response.json()['id']}").json()
        self.assertEqual([p["id"] for p in preview["result"]["proposals"]], [1])
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_translations SET markdown='Kézi javítás' WHERE parasha=? AND item='29:2'", (self.key,))
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/remaining").status_code, 409)

    def test_name_replacement_protects_markup_and_word_boundaries(self):
        self.assertEqual(names.replace_words("**Júda** [[Júda|Júda]] [Júda](Júda.md) Júdával",
                                             [{"from": "Júda", "to": "Jehuda"}]),
                         "**Jehuda** [[Júda|Júda]] [Júda](Júda.md) Júdával")
        with self.assertRaises(ValueError):
            names.replace_words("[Júda](Júda.md)", [{"from": "Júda", "to": "Jehuda"}])
        self.assertEqual(names.replace_words("Júda [külső [név]](path/(Júda))",
                                             [{"from": "Júda", "to": "Jehuda"}]),
                         "Jehuda [külső [név]](path/(Júda))")
        self.assertTrue(names.contains_hebrew("וִיהוּדָה", "יהודה"))
        for hebrew in ("אֶל־יְהוּדָה", "בֵּית־יְהוּדָה", "וַיֹּאמֶר־יְהוּדָה",
                       "אֶל־וִיהוּדָה", "אֶל־יְהוּדָה־אָחִיו"):
            with self.subTest(hebrew=hebrew):
                self.assertTrue(names.contains_hebrew(hebrew, "יהודה"))
        self.assertFalse(names.contains_hebrew("אברהם", "יהודה"))

    def test_duplicate_name_changes_replace_every_occurrence_once(self):
        text = ("Sok idő telt el, és meghalt Súá leánya, Júda felesége. "
                "Júda megvigasztalódott, majd felment juhainak nyíróihoz.")
        change = {"from": "Júda", "to": "Jehuda"}
        self.assertEqual(names.replace_words(text, [change, change]),
                         "Sok idő telt el, és meghalt Súá leánya, Jehuda felesége. "
                         "Jehuda megvigasztalódott, majd felment juhainak nyíróihoz.")
        with self.assertRaises(ValueError):
            names.replace_words(text, [change, {"from": "Júda", "to": "Más"}])
        self.assertEqual(names.replace_words("Júda és Jehuda",
                         [{"from": "Júda", "to": "Jehuda"}, {"from": "Jehuda", "to": "Júda"}]),
                         "Jehuda és Júda")

    def test_retry_unresolved_applied_job_preserves_and_checks_current_verses(self):
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/retry-unresolved").status_code, 401)
        self.admin()
        self.name_fixture()
        result = self.discover_names()
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [0, 1]}).status_code, 200)
        candidate = result["unresolved"][0]
        candidate["reason"] = "A cserélendő szó nem található: Júda"
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_name_jobs SET result=? WHERE id='test'", (json.dumps(result, ensure_ascii=False),))
        async def answer(model, system, request, **kwargs):
            payload = json.loads(request)
            self.assertEqual(len(payload["verses"]), 1)
            self.assertEqual(payload["verses"][0]["id"], candidate["id"])
            return self.result([{"id": candidate["id"], "changes": [
                {"from": "Júda", "to": "Jehuda"}, {"from": "Júda", "to": "Jehuda"}]}])
        with patch.object(names.llm, "complete", new=AsyncMock(side_effect=answer)) as mock:
            with TestClient(self.app) as client:
                response = client.post("/api/admin/torah-names/preview/test/retry-unresolved")
                self.assertEqual(response.status_code, 200, response.text)
                job_id = response.json()["id"]
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    job = client.get(f"/api/admin/torah-names/preview/{job_id}").json()
                    if job["state"] != "running":
                        break
                    time.sleep(0.02)
                self.assertEqual(job["state"], "done")
                self.assertEqual(job["result"]["proposals"][0]["after"], "Jehuda vidéke")
                self.assertEqual(mock.await_count, 1)
                with closing(names.database(self.root)) as db, db:
                    db.execute("UPDATE torah_translations SET markdown='Kézi javítás' WHERE parasha=? AND item='29:3'", (self.key,))
                self.assertEqual(client.post(f"/api/admin/torah-names/preview/{job_id}/apply",
                                             json={"ids": [candidate["id"]]}).status_code, 409)
                with closing(names.database(self.root)) as db, db:
                    db.execute("UPDATE torah_translations SET markdown='Júda vidéke' WHERE parasha=? AND item='29:3'", (self.key,))
                self.assertEqual(client.post(f"/api/admin/torah-names/preview/{job_id}/apply",
                                             json={"ids": [candidate["id"]]}).status_code, 200)
                self.assertEqual(client.get(self.url + "/29:3").json()["markdown"], "Jehuda vidéke")
                self.assertEqual(client.post("/api/admin/torah-names/preview/test/retry-unresolved").status_code, 409)

    def test_name_search_checks_hungarian_even_without_hebrew_name(self):
        self.admin()
        (self.parasha / "HU.md").write_text(
            "# 29. fejezet\n**1.** Júda beszélt **2.** Második **3.** Harmadik **4.** Negyedik\n",
            encoding="utf-8")
        (self.parasha / "HE.md").write_text(
            "# כט\n**{א}** יְהוּדָה **{ב}** אֶל־יְהוּדָה **{ג}** וַיֹּאמֶר **{ד}** אַבְרָהָם\n",
            encoding="utf-8")
        verses, _ = self.source()
        texts = ["Júda beszélt", "Júdának szólt", "Júda válaszolt", "Ábrahám szólt"]
        with closing(names.database(self.root)) as db, db:
            for verse, text in zip(verses, texts):
                db.execute("INSERT INTO torah_translations VALUES (?,?,?,?,?,?,?,?)",
                           (self.key, verse["ref"], text, 0, "test", "hash",
                            translation.source_fingerprint(verse), "[]"))
            db.execute("INSERT INTO torah_name_jobs VALUES ('test', 'running', 0, 0, '', '')")

        calls = []
        async def answer(model, system, request, **kwargs):
            payload = json.loads(request)
            calls.append((system, payload))
            if len(calls) == 1:
                return SimpleNamespace(text=json.dumps({"hebrew": "יהודה"}), truncated=False, error=None)
            return self.result([
                {"id": 0, "changes": [{"from": "Júda", "to": "Jehuda"}]},
                {"id": 1, "changes": [{"from": "Júdának", "to": "Jehudának"}]},
                {"id": 2, "changes": [{"from": "Júda", "to": "Jehuda"}]},
                {"id": 3, "changes": []},
            ])
        with patch.object(names.llm, "complete", new=AsyncMock(side_effect=answer)):
            asyncio.run(names.find_name_job(self.root, "test", "Vajece", "29:3", "Júda", "Jehuda"))
        result = self.client.get("/api/admin/torah-names/preview/test").json()["result"]
        self.assertFalse(result["source_hebrew_match"])
        self.assertEqual([v["ref"] for v in calls[0][1]["context"]], ["29:2", "29:4"])
        self.assertEqual(len(calls[1][1]["verses"]), 4)
        self.assertIn("even when the Hebrew verse does not contain", calls[1][0])
        self.assertEqual([v["ref"] for v in calls[1][1]["verses"][2]["context"]], ["29:2", "29:4"])
        self.assertEqual([(v["ref"], v["hebrew_match"], v["after"]) for v in result["proposals"]],
                         [("29:1", True, "Jehuda beszélt"), ("29:2", True, "Jehudának szólt"),
                          ("29:3", False, "Jehuda válaszolt")])
        self.assertEqual(result["unresolved"], [])
        self.assertEqual(self.client.post("/api/admin/torah-names/preview/test/apply", json={"ids": [1, 2]}).status_code, 200)
        with closing(names.database(self.root)) as db:
            rows = translation.translation_rows(db, self.key)
        self.assertEqual(rows["29:2"]["markdown"], "Jehudának szólt")
        self.assertEqual(rows["29:3"]["markdown"], "Jehuda válaszolt")
        self.assertEqual(rows["29:4"]["markdown"], "Ábrahám szólt")

    def test_name_preview_detects_source_publication_and_job_changes(self):
        self.admin()
        self.name_fixture()
        self.discover_names()
        endpoint = "/api/admin/torah-names/preview/test/apply"
        with closing(names.database(self.root)) as db, db:
            db.execute("INSERT INTO torah_jobs VALUES (?, 'running', 0, 1, '')", (self.key,))
        self.assertEqual(self.client.post(endpoint, json={"ids": [0]}).status_code, 409)
        with closing(names.database(self.root)) as db, db:
            db.execute("UPDATE torah_jobs SET state='done' WHERE parasha=?", (self.key,))
        self.client.put(self.url + "/mode", json={"mode": "ai"})
        self.assertEqual(self.client.post(endpoint, json={"ids": [0]}).status_code, 409)
        self.client.put(self.url + "/mode", json={"mode": "traditional"})
        original = (self.parasha / "HE.md").read_text(encoding="utf-8")
        (self.parasha / "HE.md").write_text(original.replace("יְהוּדָה", "אברהם"), encoding="utf-8")
        self.assertEqual(self.client.post(endpoint, json={"ids": [0]}).status_code, 409)
        with closing(names.database(self.root)) as db:
            self.assertEqual(translation.name_rules(db), [])
            self.assertEqual(translation.translation_rows(db, self.key)["29:1"]["markdown"], "**Júda** és [[Júda|Júda]]")

    def test_name_preview_http_job_persists(self):
        self.name_fixture()
        self.admin()
        answers = [
            SimpleNamespace(text=json.dumps({"hebrew": "יהודה"}), truncated=False, error=None),
            self.result([{"id": 0, "changes": [{"from": "Júda", "to": "Jehuda"}]},
                         {"id": 1, "changes": []}, {"id": 2, "changes": []}]),
        ]
        with patch.object(names.llm, "complete", new=AsyncMock(side_effect=answers)):
            with TestClient(self.app) as client:
                response = client.post("/api/admin/torah-names/preview",
                                       json={"slug": "Vajece", "ref": "29:1",
                                             "selected": "Júda", "canonical": "Jehuda"})
                self.assertEqual(response.status_code, 200, response.text)
                job_id = response.json()["id"]
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    job = client.get(f"/api/admin/torah-names/preview/{job_id}").json()
                    if job["state"] != "running":
                        break
                    time.sleep(0.02)
                self.assertEqual(job["state"], "done")
                self.assertEqual(job["result"]["proposals"][0]["after"], "**Jehuda** és [[Júda|Júda]]")
                jobs = client.get("/api/admin/torah-names").json()["jobs"]
                saved_job = next(entry for entry in jobs if entry["id"] == job_id)
                self.assertEqual((saved_job["selected"], saved_job["canonical"]), ("Júda", "Jehuda"))


if __name__ == "__main__":
    unittest.main()

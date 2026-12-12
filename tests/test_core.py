from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.db.sqlite import SQLiteStore
from app.generation.llm_client import LLMClient
from app.generation.prompt_builder import sanitize_llm_answer
from app.ingestion.chunker import chunk_text
from app.schemas.settings import GeneralSettingsUpdateRequest
from app.services.settings_service import SettingsService


class ChunkerTests(unittest.TestCase):
    def test_empty_and_zero_chunk_size(self) -> None:
        self.assertEqual(chunk_text("", 100, 20), [])
        self.assertEqual(chunk_text("hello", 0, 0), ["hello"])

    def test_multilingual_sentence_splitting(self) -> None:
        text = "पहला वाक्य। दूसरा वाक्य। First sentence. Second sentence."
        chunks = chunk_text(text, chunk_size=30, chunk_overlap=0)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertIn("पहला वाक्य।", chunks[0])

    def test_oversized_sentence_does_not_prepend_overlap(self) -> None:
        long_sentence = "a" * 120 + "."
        text = f"Short intro. {long_sentence} Tail."
        chunks = chunk_text(text, chunk_size=50, chunk_overlap=20)
        self.assertIn(long_sentence, chunks)
        self.assertNotIn(f"Short intro. {long_sentence}", chunks)


class SQLiteStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.tmpdir.name) / "test.db")
        self.patcher = patch.object(settings, "sqlite_path", self.db_path)
        self.patcher.start()
        self.store = SQLiteStore()

    def tearDown(self) -> None:
        self.patcher.stop()
        self.tmpdir.cleanup()

    def test_update_knowledge_base_syncs_documents(self) -> None:
        self.store.create_document("d1", "one.pdf", "/tmp/one.pdf")
        self.store.create_document("d2", "two.pdf", "/tmp/two.pdf")
        self.store.update_document_status("d1", "ready", chunk_count=1)
        self.store.update_document_status("d2", "ready", chunk_count=1)

        self.store.create_knowledge_base("kb1", "Initial KB", ["d1", "d2"])
        kb = self.store.get_knowledge_base("kb1")
        self.assertIsNotNone(kb)
        self.assertEqual(set(kb["document_ids"]), {"d1", "d2"})

        ok = self.store.update_knowledge_base("kb1", "Renamed KB", ["d2"])
        self.assertTrue(ok)
        updated = self.store.get_knowledge_base("kb1")
        self.assertEqual(updated["name"], "Renamed KB")
        self.assertEqual(updated["document_ids"], ["d2"])

    def test_update_chat_settings_empty_fields_returns_true_when_chat_exists(self) -> None:
        self.store.create_chat("c1", "Chat 1", [])
        self.assertTrue(self.store.update_chat_settings("c1", title="   "))
        self.assertFalse(self.store.update_chat_settings("missing", title="New"))

    def test_get_stats_and_clear_all(self) -> None:
        self.store.create_document("d1", "one.pdf", "/tmp/one.pdf")
        self.store.create_knowledge_base("kb1", "KB", ["d1"])
        self.store.create_chat("c1", "Chat", ["d1"])
        self.assertEqual(self.store.get_stats(), {"documents": 1, "chats": 1, "knowledge_bases": 1})

        self.store.clear_all()
        self.assertEqual(self.store.get_stats(), {"documents": 0, "chats": 0, "knowledge_bases": 0})


class _DummyVectorStore:
    def __init__(self) -> None:
        self.cleared = False

    def count(self) -> int:
        return 0 if self.cleared else 5

    def list_chunks(self, limit: int = 50, offset: int = 0) -> list:
        return [] if self.cleared else [{"id": "c1", "doc_name": "doc.pdf", "page": 1, "chunk_index": 0, "preview": "hello"}]

    def clear(self) -> None:
        self.cleared = True


class _DummyEmbedder:
    def __init__(self) -> None:
        self.model_name = settings.embedding_model

    def set_model(self, model_name: str) -> None:
        self.model_name = model_name


class SettingsServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.db_path = str(self.root / "test.db")
        self.upload_dir = self.root / "uploads"
        self.upload_dir.mkdir(parents=True, exist_ok=True)
        self.env_file = self.root / ".env"
        self.env_file.write_text("OLLAMA_MODEL=old-model\n", encoding="utf-8")

        self.p1 = patch.object(settings, "sqlite_path", self.db_path)
        self.p2 = patch.object(settings, "upload_dir", str(self.upload_dir))
        self.p3 = patch.object(settings, "ollama_model", "old-model")
        self.p4 = patch.object(settings, "chunk_size", 900)
        self.p5 = patch.object(settings, "chunk_overlap", 150)
        for p in (self.p1, self.p2, self.p3, self.p4, self.p5):
            p.start()

        self.store = SQLiteStore()
        self.vector = _DummyVectorStore()
        self.llm = LLMClient()
        self.embedder = _DummyEmbedder()
        self.service = SettingsService(
            self.store, self.vector, self.llm, embedder=self.embedder, env_path=self.env_file
        )

    def tearDown(self) -> None:
        for p in (self.p5, self.p4, self.p3, self.p2, self.p1):
            p.stop()
        self.tmpdir.cleanup()

    def test_update_settings_persists_env_and_validates_overlap(self) -> None:
        with self.assertRaises(BadRequestError):
            self.service.update_settings(GeneralSettingsUpdateRequest(chunk_size=300, chunk_overlap=300))

        with patch.object(self.service, "list_ollama_models", return_value=["qwen3.5:9b"]):
            res = self.service.update_settings(GeneralSettingsUpdateRequest(ollama_model="qwen3.5:9b"))
        self.assertEqual(res.ollama_model, "qwen3.5:9b")
        self.assertEqual(self.llm.model, "qwen3.5:9b")
        self.assertIn("OLLAMA_MODEL=qwen3.5:9b", self.env_file.read_text(encoding="utf-8"))

        with patch.object(self.service, "list_ollama_models", return_value=["qwen3.5:9b"]):
            emb_res = self.service.update_settings(
                GeneralSettingsUpdateRequest(embedding_model="sentence-transformers/all-MiniLM-L6-v2")
            )
        self.assertEqual(emb_res.embedding_model, "sentence-transformers/all-MiniLM-L6-v2")
        self.assertEqual(self.embedder.model_name, "sentence-transformers/all-MiniLM-L6-v2")
        self.assertIn(
            "EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2",
            self.env_file.read_text(encoding="utf-8"),
        )

    def test_inspect_database_returns_contents(self) -> None:
        self.store.create_document("d1", "sample.pdf", "/tmp/sample.pdf")
        self.store.update_document_status("d1", "ready", chunk_count=1)
        self.store.create_knowledge_base("kb1", "My KB", ["d1"])
        self.store.create_chat("c1", "My Chat", ["d1"])

        docs = self.service.inspect_database(tab="documents", limit=50, offset=0)
        kbs = self.service.inspect_database(tab="knowledge_bases", limit=50, offset=0)
        chats = self.service.inspect_database(tab="chats", limit=50, offset=0)
        chunks = self.service.inspect_database(tab="chunks", limit=50, offset=0)

        self.assertEqual(docs.total, 1)
        self.assertEqual(len(docs.items), 1)
        self.assertEqual(kbs.total, 1)
        self.assertEqual(chats.total, 1)
        self.assertEqual(len(chunks.items), 1)

    def test_clear_database_clears_all_stores(self) -> None:
        (self.upload_dir / "sample.pdf").write_bytes(b"%PDF")
        self.store.create_document("d1", "sample.pdf", str(self.upload_dir / "sample.pdf"))
        res = self.service.clear_database()
        self.assertTrue(res.cleared)
        self.assertTrue(self.vector.cleared)
        self.assertEqual(res.database.documents, 0)
        self.assertFalse((self.upload_dir / "sample.pdf").exists())


class LLMClientTests(unittest.TestCase):
    def test_truncate_prompt_preserves_question_tail(self) -> None:
        prompt = ("System instructions.\n" * 50) + ("Context: " + "x" * 5000) + "\n\nQuestion: What is X?\n\nAnswer:"
        short = LLMClient._truncate_prompt(prompt, limit=4000)
        self.assertLessEqual(len(short), 4000)
        self.assertTrue(short.endswith("Question: What is X?\n\nAnswer:"))

    def test_sanitize_llm_answer_strips_leaked_tags(self) -> None:
        raw = (
            "[KB_EXACT]\n"
            "[Source: resume.pdf | page 1]\n"
            "[Copy the exact sentence(s) from the Context that support your answer]\n"
            "He worked with Python and PostgreSQL.\n"
            "[[/KB_EXCEPT]]"
        )
        self.assertEqual(sanitize_llm_answer(raw), "He worked with Python and PostgreSQL.")


if __name__ == "__main__":
    unittest.main()

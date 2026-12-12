from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.core.config import settings
from app.db.sqlite import SQLiteStore
from app.generation.llm_client import LLMClient
from app.ingestion.chunker import chunk_text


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


class LLMClientTests(unittest.TestCase):
    def test_truncate_prompt_preserves_question_tail(self) -> None:
        prompt = ("System instructions.\n" * 50) + ("Context: " + "x" * 5000) + "\n\nQuestion: What is X?\n\nAnswer:"
        short = LLMClient._truncate_prompt(prompt, limit=4000)
        self.assertLessEqual(len(short), 4000)
        self.assertTrue(short.endswith("Question: What is X?\n\nAnswer:"))


if __name__ == "__main__":
    unittest.main()

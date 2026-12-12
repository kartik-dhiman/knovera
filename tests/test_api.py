from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.container import container
from app.db.sqlite import SQLiteStore
from app.generation.llm_client import LLMClient
from app.main import app
from app.retrieval.retriever import RetrievedChunk
from app.services.chat_service import ChatService
from app.services.document_service import DocumentService
from app.services.knowledge_base_service import KnowledgeBaseService
from app.services.settings_service import SettingsService


class _FakeVectorStore:
    def __init__(self) -> None:
        self.deleted_docs: list[str] = []
        self.cleared = False

    def count(self) -> int:
        return 0

    def list_chunks(self, limit: int = 50, offset: int = 0) -> list:
        return []

    def delete_document_chunks(self, doc_id: str) -> None:
        self.deleted_docs.append(doc_id)

    def clear(self) -> None:
        self.cleared = True


class _FakeRetriever:
    def retrieve(self, query: str, top_k: int | None = None, doc_ids=None):
        return [
            RetrievedChunk(
                text="Python is used for the backend.",
                score=0.92,
                doc_id="d1",
                doc_name="guide.pdf",
                page=1,
                chunk_index=0,
            )
        ]


class _FakeIngestion:
    def ingest_pdf(self, doc_id: str, pdf_path: str, doc_name: str) -> int:
        return 1


class APIIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.db_path = str(self.root / "api_test.db")
        self.upload_dir = self.root / "uploads"
        self.upload_dir.mkdir(parents=True, exist_ok=True)
        self.env_file = self.root / ".env"
        self.env_file.write_text("OLLAMA_MODEL=qwen3.5:9b\n", encoding="utf-8")

        self.patchers = [
            patch.object(settings, "sqlite_path", self.db_path),
            patch.object(settings, "upload_dir", str(self.upload_dir)),
        ]
        for p in self.patchers:
            p.start()

        sqlite = SQLiteStore()
        vector = _FakeVectorStore()
        llm = LLMClient()
        retriever = _FakeRetriever()

        self.container_patcher = patch.dict(
            container._instances,
            {
                "sqlite": sqlite,
                "vector": vector,
                "llm": llm,
                "retriever": retriever,
                "documents": DocumentService(sqlite, vector, _FakeIngestion()),
                "knowledge_bases": KnowledgeBaseService(sqlite),
                "chats": ChatService(sqlite, retriever, llm),
                "settings": SettingsService(sqlite, vector, llm, env_path=self.env_file),
            },
        )
        self.container_patcher.start()

        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.container_patcher.stop()
        for p in reversed(self.patchers):
            p.stop()
        self.tmpdir.cleanup()

    def test_health_and_home_page(self) -> None:
        self.assertEqual(self.client.get("/health").json(), {"status": "ok"})
        home = self.client.get("/")
        self.assertEqual(home.status_code, 200)
        self.assertIn("Knovera", home.text)

    def test_ingest_rejects_mixed_non_pdf_atomically(self) -> None:
        res = self.client.post(
            "/api/ingest",
            files=[
                ("files", ("good.pdf", b"%PDF-1.4", "application/pdf")),
                ("files", ("bad.txt", b"hello", "text/plain")),
            ],
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.client.get("/api/documents").json()["items"], [])

    def test_knowledge_base_crud_and_404(self) -> None:
        self.assertEqual(self.client.get("/api/knowledge-bases/missing").status_code, 404)
        created = self.client.post("/api/knowledge-bases", json={"name": "Engineering", "document_ids": []})
        self.assertEqual(created.status_code, 200)
        kb_id = created.json()["id"]
        self.assertEqual(created.json()["name"], "Engineering")

        deleted = self.client.delete(f"/api/knowledge-bases/{kb_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get(f"/api/knowledge-bases/{kb_id}").status_code, 404)

    def test_chat_ask_and_websocket_streaming(self) -> None:
        chat = self.client.post("/api/chats", json={"title": "Test Chat"}).json()
        chat_id = chat["id"]

        with patch.object(container.llm, "generate", return_value="Python is used."):
            ask_res = self.client.post(f"/api/chats/{chat_id}/ask", json={"question": "What language?"})
        self.assertEqual(ask_res.status_code, 200)
        self.assertEqual(ask_res.json()["answer"], "Python is used.")
        self.assertEqual(ask_res.json()["used_chunks"], 1)

        with patch.object(container.llm, "generate_stream", return_value=iter(["Hello", " world"])):
            with self.client.websocket_connect(f"/api/chats/ws/{chat_id}") as ws:
                ws.send_json({"question": "   "})
                err_evt = ws.receive_json()
                self.assertIn("error", err_evt)

                ws.send_json({"question": "Say hello", "citation_mode": True, "top_k": 3})
                events = []
                while True:
                    evt = ws.receive_json()
                    events.append(evt)
                    if evt.get("type") == "complete":
                        break
                tokens = "".join(e["content"] for e in events if e.get("type") == "token")
                self.assertEqual(tokens, "Hello world")

        detail = self.client.get(f"/api/chats/{chat_id}").json()
        assistant_msgs = [m for m in detail["messages"] if m["role"] == "assistant"]
        self.assertEqual(len(assistant_msgs), 2)
        self.assertTrue(len(assistant_msgs[0]["citations"]) >= 1)
        self.assertEqual(assistant_msgs[0]["citations"][0]["doc_name"], "guide.pdf")

    def test_settings_url_validation_and_clear_db(self) -> None:
        bad = self.client.patch("/api/settings", json={"ollama_base_url": "ftp://evil.local"})
        self.assertEqual(bad.status_code, 400)

        cleared = self.client.post("/api/settings/clear-db")
        self.assertEqual(cleared.status_code, 200)
        self.assertTrue(cleared.json()["cleared"])


if __name__ == "__main__":
    unittest.main()

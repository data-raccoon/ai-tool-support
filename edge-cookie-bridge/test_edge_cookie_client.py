"""Tests for the generic Edge cookie bridge client.

Run with:
    & "$env:USERPROFILE\.venvs\all\Scripts\python.exe" test_edge_cookie_client.py
"""

from __future__ import annotations

import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import edge_cookie_client


class FakeDuplexStream:
    """Duplex stand-in for the named pipe.

    Parses the request written by the client and answers through the
    given responder callable, echoing the request ID like the real bridge.
    """

    def __init__(self, responder) -> None:
        self._responder = responder
        self._read_buffer = io.BytesIO()
        self._loaded = False
        self.written = io.BytesIO()

    def write(self, data: bytes) -> int:
        return self.written.write(data)

    def flush(self) -> None:
        pass

    def read(self, length: int) -> bytes:
        if not self._loaded:
            self._loaded = True
            raw = self.written.getvalue()
            request = json.loads(raw[4:].decode("utf-8"))
            response = self._responder(request)
            payload = json.dumps(response).encode("utf-8")
            self._read_buffer = io.BytesIO(
                struct.pack("<I", len(payload)) + payload
            )
        return self._read_buffer.read(length)


class UrlValidationTests(unittest.TestCase):
    def test_is_https_url_accepts_https_urls(self) -> None:
        self.assertTrue(edge_cookie_client.is_https_url("https://example.test/"))
        self.assertTrue(
            edge_cookie_client.is_https_url("https://www.youtube.com/watch?v=abc123")
        )

    def test_is_https_url_rejects_other_schemes_and_missing_hosts(self) -> None:
        self.assertFalse(edge_cookie_client.is_https_url("http://example.test/"))
        self.assertFalse(edge_cookie_client.is_https_url("ftp://example.test/"))
        self.assertFalse(edge_cookie_client.is_https_url("example.test/"))
        self.assertFalse(edge_cookie_client.is_https_url("https:///no-host"))

    def test_host_matches_allowed_list_exact_and_subdomain(self) -> None:
        allowed = ["youtube.com", "example.test"]
        self.assertTrue(
            edge_cookie_client.host_matches_allowed_list("youtube.com", allowed)
        )
        self.assertTrue(
            edge_cookie_client.host_matches_allowed_list("www.youtube.com", allowed)
        )
        self.assertTrue(
            edge_cookie_client.host_matches_allowed_list("WWW.YOUTUBE.COM", allowed)
        )
        self.assertTrue(
            edge_cookie_client.host_matches_allowed_list("api.example.test", allowed)
        )

    def test_host_matches_allowed_list_rejects_spoofs_and_unknown_hosts(self) -> None:
        allowed = ["youtube.com"]
        self.assertFalse(
            edge_cookie_client.host_matches_allowed_list(
                "youtube.com.example.test", allowed
            )
        )
        self.assertFalse(
            edge_cookie_client.host_matches_allowed_list("notyoutube.com", allowed)
        )
        self.assertFalse(
            edge_cookie_client.host_matches_allowed_list("youtube.com", [])
        )


class ProtocolTests(unittest.TestCase):
    def test_protocol_message_round_trip(self) -> None:
        stream = io.BytesIO()
        expected = {"type": "get_cookies", "url": "https://example.test/"}
        edge_cookie_client.write_message(stream, expected)
        stream.seek(0)
        self.assertEqual(edge_cookie_client.read_message(stream), expected)

    def test_read_message_rejects_invalid_lengths(self) -> None:
        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client.read_message(io.BytesIO(struct.pack("<I", 0)))
        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client.read_message(
                io.BytesIO(struct.pack("<I", edge_cookie_client.MAX_MESSAGE_BYTES + 1))
            )

    def test_read_message_rejects_truncated_payload(self) -> None:
        stream = io.BytesIO(struct.pack("<I", 100) + b"short")
        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client.read_message(stream)

    def test_write_message_rejects_oversized_payload(self) -> None:
        with mock.patch.object(edge_cookie_client, "MAX_MESSAGE_BYTES", 2):
            with self.assertRaises(edge_cookie_client.BridgeError):
                edge_cookie_client.write_message(io.BytesIO(), {"a": 1})

    def test_request_over_stream_returns_cookie_dicts_only(self) -> None:
        def responder(request: dict) -> dict:
            return {
                "type": "cookies_result",
                "requestId": request["requestId"],
                "cookies": [
                    {"name": "SID", "value": "secret", "domain": ".example.test"},
                    "not-a-dict",
                ],
            }

        cookies = edge_cookie_client._request_cookies_over_stream(
            FakeDuplexStream(responder), "https://example.test/"
        )
        self.assertEqual(cookies, [{"name": "SID", "value": "secret", "domain": ".example.test"}])

    def test_request_over_stream_raises_on_error_response(self) -> None:
        def responder(request: dict) -> dict:
            return {
                "type": "error",
                "requestId": request["requestId"],
                "error": "URL host is not allowed by the bridge configuration",
            }

        with self.assertRaises(edge_cookie_client.BridgeError) as context:
            edge_cookie_client._request_cookies_over_stream(
                FakeDuplexStream(responder), "https://example.test/"
            )
        self.assertIn("not allowed", str(context.exception))

    def test_request_over_stream_rejects_mismatched_request_id(self) -> None:
        def responder(request: dict) -> dict:
            return {
                "type": "cookies_result",
                "requestId": "someone-else",
                "cookies": [],
            }

        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client._request_cookies_over_stream(
                FakeDuplexStream(responder), "https://example.test/"
            )

    def test_request_over_stream_rejects_unexpected_type(self) -> None:
        def responder(request: dict) -> dict:
            return {"type": "hello", "requestId": request["requestId"]}

        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client._request_cookies_over_stream(
                FakeDuplexStream(responder), "https://example.test/"
            )

    def test_request_over_stream_rejects_invalid_cookie_collection(self) -> None:
        def responder(request: dict) -> dict:
            return {
                "type": "cookies_result",
                "requestId": request["requestId"],
                "cookies": "not-a-list",
            }

        with self.assertRaises(edge_cookie_client.BridgeError):
            edge_cookie_client._request_cookies_over_stream(
                FakeDuplexStream(responder), "https://example.test/"
            )

    def test_request_cookies_rejects_non_https_before_touching_pipe(self) -> None:
        with self.assertRaises(ValueError):
            edge_cookie_client.request_cookies("http://example.test/")

    def test_request_cookies_raises_when_pipe_is_unavailable(self) -> None:
        bogus_pipe = r"\\.\pipe\edge_cookie_bridge_test_not_installed"
        with mock.patch.object(edge_cookie_client, "PIPE_PATH", bogus_pipe):
            with self.assertRaises(edge_cookie_client.BridgeError):
                edge_cookie_client.request_cookies(
                    "https://example.test/", timeout_seconds=0.05
                )


class CookieFileTests(unittest.TestCase):
    def test_netscape_cookie_lines_handles_http_only_and_rejects_newlines(self) -> None:
        lines = edge_cookie_client.netscape_cookie_lines(
            [
                {
                    "domain": ".example.test",
                    "hostOnly": False,
                    "httpOnly": True,
                    "name": "SID",
                    "path": "/",
                    "secure": True,
                    "expirationDate": 1234.8,
                    "value": "secret",
                },
                {"domain": ".example.test", "name": "BAD\nNAME", "value": "x"},
            ]
        )
        self.assertEqual(lines[0], "# Netscape HTTP Cookie File")
        self.assertEqual(
            lines[1],
            "#HttpOnly_.example.test\tTRUE\t/\tTRUE\t1234\tSID\tsecret",
        )
        self.assertEqual(len(lines), 2)

    def test_create_cookie_file_writes_netscape_format_and_erases(self) -> None:
        cookie = {
            "domain": ".example.test",
            "hostOnly": False,
            "httpOnly": False,
            "name": "SID",
            "path": "/",
            "secure": True,
            "expirationDate": 1234.8,
            "value": "secret",
        }
        with mock.patch.object(
            edge_cookie_client, "request_cookies", return_value=[cookie]
        ):
            path = edge_cookie_client.create_cookie_file("https://example.test/")
        try:
            content = path.read_text(encoding="utf-8")
            self.assertTrue(content.startswith("# Netscape HTTP Cookie File\n"))
            self.assertIn(".example.test\tTRUE\t/\tTRUE\t1234\tSID\tsecret", content)
        finally:
            edge_cookie_client.erase_cookie_file(path)
        self.assertFalse(path.exists())

    def test_create_cookie_file_rejects_empty_cookie_list(self) -> None:
        with mock.patch.object(
            edge_cookie_client, "request_cookies", return_value=[]
        ):
            with self.assertRaises(edge_cookie_client.BridgeError):
                edge_cookie_client.create_cookie_file("https://example.test/")

    def test_create_cookie_file_rejects_unusable_cookies(self) -> None:
        with mock.patch.object(
            edge_cookie_client,
            "request_cookies",
            return_value=[{"domain": ".example.test", "name": "BAD\nNAME", "value": "x"}],
        ):
            with self.assertRaises(edge_cookie_client.BridgeError):
                edge_cookie_client.create_cookie_file("https://example.test/")

    def test_erase_cookie_file_tolerates_none_and_missing_files(self) -> None:
        edge_cookie_client.erase_cookie_file(None)
        with tempfile.TemporaryDirectory() as temporary:
            missing = Path(temporary) / "missing.txt"
            edge_cookie_client.erase_cookie_file(missing)
            self.assertFalse(missing.exists())


if __name__ == "__main__":
    unittest.main()

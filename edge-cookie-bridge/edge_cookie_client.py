"""Client helpers for the installed Edge native-messaging cookie bridge."""

from __future__ import annotations

import ctypes
import json
import os
import struct
import tempfile
import uuid
from pathlib import Path
from typing import BinaryIO, Iterable
from urllib.parse import urlparse


PIPE_PATH = r"\\.\pipe\edge_cookie_bridge_v1"
MAX_MESSAGE_BYTES = 1024 * 1024


class BridgeError(RuntimeError):
    """Raised when the Edge cookie bridge cannot satisfy a request."""


def is_https_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme.lower() == "https" and bool(parsed.hostname)


def host_matches_allowed_list(host: str, allowed_hosts: Iterable[str]) -> bool:
    """Mirror of the host-side allowlist check: exact host or subdomain."""
    host = host.lower()
    for allowed in allowed_hosts:
        allowed = allowed.lower()
        if host == allowed or host.endswith("." + allowed):
            return True
    return False


def _read_exact(stream: BinaryIO, length: int) -> bytes:
    chunks: list[bytes] = []
    remaining = length
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            raise BridgeError("Edge cookie bridge disconnected")
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def write_message(stream: BinaryIO, message: dict) -> None:
    payload = json.dumps(message, separators=(",", ":")).encode("utf-8")
    if not 0 < len(payload) <= MAX_MESSAGE_BYTES:
        raise BridgeError("Invalid bridge message length")
    stream.write(struct.pack("<I", len(payload)))
    stream.write(payload)
    stream.flush()


def read_message(stream: BinaryIO) -> dict:
    (length,) = struct.unpack("<I", _read_exact(stream, 4))
    if not 0 < length <= MAX_MESSAGE_BYTES:
        raise BridgeError("Invalid bridge message length")
    message = json.loads(_read_exact(stream, length).decode("utf-8"))
    if not isinstance(message, dict):
        raise BridgeError("Invalid bridge response")
    return message


def _request_cookies_over_stream(stream: BinaryIO, url: str) -> list[dict]:
    request_id = uuid.uuid4().hex
    write_message(
        stream,
        {"type": "get_cookies", "requestId": request_id, "url": url},
    )
    response = read_message(stream)

    if response.get("type") == "error":
        raise BridgeError(str(response.get("error") or "Unknown bridge error"))
    if response.get("type") != "cookies_result":
        raise BridgeError("Unexpected bridge response")
    if response.get("requestId") != request_id:
        raise BridgeError("Mismatched bridge response")
    cookies = response.get("cookies")
    if not isinstance(cookies, list):
        raise BridgeError("Bridge returned an invalid cookie collection")
    return [cookie for cookie in cookies if isinstance(cookie, dict)]


def request_cookies(url: str, timeout_seconds: float = 20.0) -> list[dict]:
    if not is_https_url(url):
        raise ValueError("The Edge cookie bridge accepts only HTTPS URLs")
    timeout_ms = max(1, min(int(timeout_seconds * 1000), 0xFFFFFFFE))
    if not ctypes.windll.kernel32.WaitNamedPipeW(PIPE_PATH, timeout_ms):
        error = ctypes.get_last_error()
        raise BridgeError(
            "Edge cookie bridge is unavailable. Ensure Edge is running and the "
            f"extension is enabled (Windows error {error})."
        )

    with open(PIPE_PATH, "r+b", buffering=0) as pipe:
        return _request_cookies_over_stream(pipe, url)


def _safe_field(value: object) -> str | None:
    text = str(value if value is not None else "")
    return None if any(character in text for character in "\t\r\n") else text


def netscape_cookie_lines(cookies: Iterable[dict]) -> list[str]:
    lines = ["# Netscape HTTP Cookie File"]
    for cookie in cookies:
        name = _safe_field(cookie.get("name"))
        value = _safe_field(cookie.get("value"))
        domain = _safe_field(cookie.get("domain"))
        path = _safe_field(cookie.get("path") or "/")
        if not name or value is None or not domain or path is None:
            continue
        include_subdomains = "FALSE" if cookie.get("hostOnly") else "TRUE"
        secure = "TRUE" if cookie.get("secure") else "FALSE"
        try:
            expiration = str(int(float(cookie.get("expirationDate") or 0)))
        except (TypeError, ValueError):
            expiration = "0"
        if cookie.get("httpOnly"):
            domain = f"#HttpOnly_{domain}"
        lines.append(
            "\t".join(
                [domain, include_subdomains, path, secure, expiration, name, value]
            )
        )
    return lines


def create_cookie_file(url: str, timeout_seconds: float = 20.0) -> Path:
    cookies = request_cookies(url, timeout_seconds)
    if not cookies:
        raise BridgeError("Edge returned no cookies for this URL")
    lines = netscape_cookie_lines(cookies)
    if len(lines) == 1:
        raise BridgeError("Edge returned no usable cookies")
    temporary = tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", suffix=".txt", prefix="edge-session-", delete=False
    )
    try:
        temporary.write("\n".join(lines) + "\n")
        temporary.close()
    except Exception:
        temporary.close()
        Path(temporary.name).unlink(missing_ok=True)
        raise
    return Path(temporary.name)


def erase_cookie_file(path: Path | None) -> None:
    if path is None:
        return
    try:
        if path.is_file():
            with path.open("r+b") as stream:
                stream.write(b"\0" * path.stat().st_size)
                stream.flush()
                os.fsync(stream.fileno())
    finally:
        path.unlink(missing_ok=True)

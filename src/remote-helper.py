#!/usr/bin/env python3
"""Dependency-free filesystem helper for the Codex remote workspace.

The process handles one JSON request from stdin and writes one JSON response to
stdout. A root in a request establishes the remote workspace boundary. Browse
is also available before a workspace has been selected and does not need root.

The UTF-8 BOM and line-ending rules are adapted from the MIT-licensed
@zhangfengshun/dsh-remote-ssh 2.4.57 implementation in lib/index.js.
Copyright (c) 2025 dsh-remote-ssh contributors.

Upstream MIT license notice

Copyright (c) 2025 dsh-remote-ssh contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat as stat_module
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows fallback
    fcntl = None

try:
    import msvcrt
except ImportError:  # pragma: no cover - non-Windows hosts
    msvcrt = None


READ_LIMIT = 2 * 1024 * 1024
SEARCH_FILE_LIMIT = 2 * 1024 * 1024
SEARCH_MATCH_LIMIT = 100
IGNORED_DIRECTORIES = {".git", "node_modules", ".venv"}
SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class HelperError(Exception):
    """An expected request or filesystem failure."""

    def __init__(self, code: str, message: str, current_sha256: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.current_sha256 = current_sha256


def fail(code: str, message: str, current_sha256: str | None = None) -> None:
    raise HelperError(code, message, current_sha256)


def _text(value: Any, field: str) -> str:
    if not isinstance(value, str):
        fail("INVALID_REQUEST", f"{field} must be a string")
    return value


def _canonical_root(raw_root: Any) -> Path:
    root_text = _text(raw_root, "root")
    if not root_text:
        fail("INVALID_REQUEST", "root must not be empty")
    try:
        root = Path(root_text).expanduser().resolve(strict=True)
    except (OSError, RuntimeError, ValueError) as exc:
        fail("NOT_FOUND", f"cannot resolve root: {exc}")
    if not root.is_dir():
        fail("NOT_DIRECTORY", f"root is not a directory: {root}")
    return root


def _path_inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _resolve_bound(root: Path, raw_path: Any, *, allow_missing: bool = True) -> tuple[Path, Path]:
    """Return the lexical path and its symlink-resolved target."""
    path_text = "." if raw_path is None or raw_path == "" else _text(raw_path, "path")
    try:
        candidate = Path(path_text).expanduser()
    except (RuntimeError, ValueError) as exc:
        fail("INVALID_REQUEST", f"invalid path: {exc}")
    if not candidate.is_absolute():
        candidate = root / candidate
    try:
        resolved = candidate.resolve(strict=not allow_missing)
    except FileNotFoundError:
        fail("NOT_FOUND", f"path does not exist: {path_text}")
    except (OSError, RuntimeError, ValueError) as exc:
        fail("IO_ERROR", f"cannot resolve path: {exc}")
    if not _path_inside(candidate, root):
        fail("OUT_OF_BOUNDS", f"path is outside the workspace root: {path_text}")
    if not _path_inside(resolved, root):
        fail("OUT_OF_BOUNDS", f"path is outside the workspace root: {path_text}")
    return candidate, resolved


def _relative(root: Path, path: Path) -> str:
    rel = path.relative_to(root).as_posix()
    return rel or "."


def _display_path(root: Path, lexical_path: Path) -> str:
    """Name an in-root path without following its final symlink."""
    normalized = Path(os.path.abspath(lexical_path))
    if not _path_inside(normalized, root):
        fail("OUT_OF_BOUNDS", f"path is outside the workspace root: {lexical_path}")
    return _relative(root, normalized)


def _type_for_mode(mode: int) -> str:
    if stat_module.S_ISDIR(mode):
        return "directory"
    if stat_module.S_ISREG(mode):
        return "file"
    if stat_module.S_ISLNK(mode):
        return "symlink"
    return "other"


def _metadata(path: Path, *, follow_symlinks: bool) -> tuple[str, int | None, float | None]:
    try:
        info = path.stat() if follow_symlinks else path.lstat()
    except FileNotFoundError:
        fail("NOT_FOUND", f"path does not exist: {path}")
    except OSError as exc:
        fail("IO_ERROR", f"cannot stat {path}: {exc}")
    size = info.st_size if stat_module.S_ISREG(info.st_mode) else None
    return _type_for_mode(info.st_mode), size, info.st_mtime * 1000


def _entry(path: Path, display_path: str) -> dict[str, Any]:
    """Build an entry without following symlinks."""
    try:
        info = path.lstat()
        return {
            "name": path.name,
            "path": display_path,
            "type": _type_for_mode(info.st_mode),
            "size": info.st_size if stat_module.S_ISREG(info.st_mode) else None,
            "modifiedAt": info.st_mtime * 1000,
        }
    except FileNotFoundError:
        return {"name": path.name, "path": display_path, "type": "other", "size": None, "modifiedAt": None}
    except OSError as exc:
        fail("IO_ERROR", f"cannot inspect {path}: {exc}")


def _directory_entries(directory: Path, *, root: Path | None, display_directory: str | None = None) -> list[dict[str, Any]]:
    try:
        entries = list(os.scandir(directory))
    except FileNotFoundError:
        fail("NOT_FOUND", f"directory does not exist: {directory}")
    except NotADirectoryError:
        fail("NOT_DIRECTORY", f"not a directory: {directory}")
    except OSError as exc:
        fail("IO_ERROR", f"cannot list {directory}: {exc}")

    result: list[dict[str, Any]] = []
    for item in entries:
        child = Path(item.path)
        if root is None:
            display = str(child)
        elif display_directory is not None:
            display = item.name if display_directory == "." else f"{display_directory}/{item.name}"
        else:
            display = _relative(root, child)
        result.append(_entry(child, display))
    result.sort(key=lambda item: (0 if item["type"] == "directory" else 1, item["name"]))
    return result


def _browse(request: dict[str, Any]) -> dict[str, Any]:
    path_text = _text(request.get("path", "."), "path") or "."
    try:
        directory = Path(path_text).expanduser().resolve(strict=True)
    except (FileNotFoundError, OSError, RuntimeError, ValueError) as exc:
        fail("NOT_FOUND", f"cannot resolve browse path: {exc}")
    if not directory.is_dir():
        fail("NOT_DIRECTORY", f"not a directory: {directory}")
    return {
        "path": str(directory),
        "parent": None if directory.parent == directory else str(directory.parent),
        "entries": _directory_entries(directory, root=None),
    }


def _require_bound(request: dict[str, Any]) -> tuple[Path, Path, Path]:
    if "root" not in request or request.get("root") in (None, ""):
        fail("INVALID_REQUEST", "root is required for this operation")
    root = _canonical_root(request["root"])
    lexical, resolved = _resolve_bound(root, request.get("path", "."))
    return root, lexical, resolved


def _list(request: dict[str, Any]) -> dict[str, Any]:
    root, lexical, directory = _require_bound(request)
    if not directory.is_dir():
        fail("NOT_DIRECTORY", f"not a directory: {directory}")
    display_directory = _display_path(root, lexical)
    return {
        "path": display_directory,
        "entries": _directory_entries(directory, root=root, display_directory=display_directory),
    }


def _stat(request: dict[str, Any]) -> dict[str, Any]:
    root, lexical, resolved = _require_bound(request)
    try:
        kind, size, modified = _metadata(lexical, follow_symlinks=False)
    except HelperError as exc:
        if request.get("expectedSha256") and exc.code == "NOT_FOUND":
            return {"path": _display_path(root, lexical), "type": "missing", "sha256": ""}
        raise
    if kind == "file":
        digest = _sha256_file(resolved)
        if request.get("expectedSha256") == digest:
            return {"path": _display_path(root, lexical), "type": kind, "unchanged": True, "sha256": digest}
        return {"path": _display_path(root, lexical), "type": kind, "size": size, "modifiedAt": modified, "sha256": digest}
    if request.get("expectedSha256"):
        return {"path": _display_path(root, lexical), "type": kind, "sha256": ""}
    result: dict[str, Any] = {
        "path": _display_path(root, lexical),
        "name": lexical.name,
        "type": kind,
        "size": size,
        "modifiedAt": modified,
    }
    if kind == "symlink":
        result["targetPath"] = str(resolved)
    return result


def _read_raw(path: Path, *, limit: int | None = READ_LIMIT) -> bytes:
    try:
        info = path.stat()
    except FileNotFoundError:
        fail("NOT_FOUND", f"file does not exist: {path}")
    except OSError as exc:
        fail("IO_ERROR", f"cannot stat {path}: {exc}")
    if stat_module.S_ISDIR(info.st_mode):
        fail("IS_DIRECTORY", f"path is a directory: {path}")
    if not stat_module.S_ISREG(info.st_mode):
        fail("UNSUPPORTED", f"path is not a regular file: {path}")
    try:
        with path.open("rb") as handle:
            data = handle.read(limit + 1) if limit is not None else handle.read()
    except OSError as exc:
        fail("IO_ERROR", f"cannot read {path}: {exc}")
    if limit is not None and len(data) > limit:
        fail("TOO_LARGE", f"file exceeds the {limit}-byte read limit: {path}")
    return data


def _decode_text(data: bytes, path: Path) -> tuple[str, str, str]:
    has_bom = data.startswith(b"\xef\xbb\xbf")
    body = data[3:] if has_bom else data
    if b"\x00" in body:
        fail("BINARY_FILE", f"binary file is not supported: {path}")
    try:
        text = body.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        fail("BINARY_FILE", f"file is not valid UTF-8: {path}")
    crlf = len(re.findall(r"\r\n", text))
    bare_lf = len(re.findall(r"(?<!\r)\n", text))
    line_ending = "crlf" if crlf > bare_lf else "lf"
    return text, "utf-8-bom" if has_bom else "utf-8", line_ending


def _read(request: dict[str, Any]) -> dict[str, Any]:
    root, lexical, path = _require_bound(request)
    if request.get("expectedSha256"):
        current = _stat({"root": request["root"], "path": request.get("path", "."), "expectedSha256": request["expectedSha256"]})
        if current.get("unchanged"):
            return {"path": current["path"], "unchanged": True, "sha256": current["sha256"]}
    data = _read_raw(path)
    content, encoding, line_ending = _decode_text(data, path)
    sha256 = hashlib.sha256(data).hexdigest()
    return {
        "path": _display_path(root, lexical),
        "content": content,
        "encoding": encoding,
        "lineEnding": line_ending,
        "sha256": sha256,
        "size": len(data),
    }


def _lock_name(path: Path) -> Path:
    uid = getattr(os, "getuid", lambda: os.getpid())()
    temp_root = Path("/tmp") if os.name == "posix" else Path(tempfile.gettempdir())
    directory = temp_root / f"codex-remote-ssh-locks-{uid}"
    try:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = directory.lstat()
        if not stat_module.S_ISDIR(info.st_mode):
            fail("IO_ERROR", "lock path is not a directory")
        if os.name == "posix" and info.st_uid != uid:
            fail("IO_ERROR", "lock directory is not a private directory owned by this user")
        if os.name == "posix" and stat_module.S_IMODE(info.st_mode) & 0o077:
            fail("IO_ERROR", "lock directory permissions are not private")
    except OSError as exc:
        fail("IO_ERROR", f"cannot create lock directory: {exc}")
    digest = hashlib.sha256(str(path).encode("utf-8")).hexdigest()
    return directory / f"{digest}.lock"


@contextmanager
def _file_lock(path: Path) -> Iterator[None]:
    lock_path = _lock_name(path)
    try:
        flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(lock_path, flags, 0o600)
    except OSError as exc:
        fail("IO_ERROR", f"cannot open lock file: {exc}")
    locked = False
    try:
        if fcntl is not None:
            fcntl.flock(fd, fcntl.LOCK_EX)
            locked = True
        elif msvcrt is not None:
            os.write(fd, b"\0")
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            locked = True
        info = os.fstat(fd)
        if not stat_module.S_ISREG(info.st_mode):
            fail("IO_ERROR", "lock file is not a regular file owned by this user")
        if os.name == "posix" and info.st_uid != os.getuid():
            fail("IO_ERROR", "lock file is not a regular file owned by this user")
        if os.name == "posix" and stat_module.S_IMODE(info.st_mode) & 0o077:
            fail("IO_ERROR", "lock file permissions are not private")
        yield
    except OSError as exc:
        fail("IO_ERROR", f"filesystem operation failed while locking {path}: {exc}")
    finally:
        try:
            if locked and fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_UN)
            elif locked and msvcrt is not None:
                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        finally:
            os.close(fd)


def _sha256_file(path: Path) -> str | None:
    try:
        with path.open("rb") as handle:
            digest = hashlib.sha256()
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
            return digest.hexdigest()
    except FileNotFoundError:
        return None
    except IsADirectoryError:
        fail("IS_DIRECTORY", f"path is a directory: {path}")
    except OSError as exc:
        fail("IO_ERROR", f"cannot hash {path}: {exc}")


def _conflict(path: Path, current: str | None) -> None:
    fail("CONFLICT", f"file changed since it was read: {path}", current)


def _write(request: dict[str, Any]) -> dict[str, Any]:
    if "expectedSha256" not in request:
        fail("INVALID_REQUEST", "expectedSha256 is required for write")
    expected = request.get("expectedSha256")
    if expected is not None:
        expected = _text(expected, "expectedSha256")
        if not SHA256_RE.fullmatch(expected):
            fail("INVALID_REQUEST", "expectedSha256 must be a SHA-256 hex digest or null")
        expected = expected.lower()
    content = _text(request.get("content", ""), "content")
    root, lexical, resolved = _require_bound(request)
    parent = resolved.parent
    if not parent.exists():
        fail("NOT_FOUND", f"parent directory does not exist: {parent}")
    if not parent.is_dir():
        fail("NOT_DIRECTORY", f"parent is not a directory: {parent}")

    with _file_lock(resolved):
        lexical_exists = os.path.lexists(lexical)
        current = _sha256_file(resolved) if resolved.exists() else None
        if lexical_exists and lexical.is_symlink() and current is None:
            _conflict(resolved, None)
        if resolved.exists() and not resolved.is_file():
            fail("IS_DIRECTORY", f"path is not a regular file: {resolved}")
        if expected is None:
            if current is not None or lexical_exists:
                _conflict(resolved, current)
        elif current != expected:
            _conflict(resolved, current)

        existing_mode = stat_module.S_IMODE(resolved.stat().st_mode) if current is not None else None
        if current is not None:
            old_data = _read_raw(resolved, limit=None)
            _, encoding, line_ending = _decode_text(old_data, resolved)
        else:
            encoding, line_ending = "utf-8", "lf"
        new_data = _encode_text(content, encoding, line_ending)

        temp_name: str | None = None
        try:
            with tempfile.NamedTemporaryFile(prefix=".codex-remote-ssh-", dir=parent, delete=False) as temp:
                temp_name = temp.name
                if existing_mode is not None:
                    os.chmod(temp.name, existing_mode)
                else:
                    previous_mask = os.umask(0)
                    os.umask(previous_mask)
                    os.chmod(temp.name, 0o666 & ~previous_mask)
                temp.write(new_data)
                temp.flush()
                os.fsync(temp.fileno())

            final_target = lexical
            try:
                final_target = lexical.resolve(strict=False)
            except (OSError, RuntimeError, ValueError):
                pass
            if final_target != resolved or not _path_inside(final_target, root):
                fail("OUT_OF_BOUNDS", "path target changed outside the workspace root")
            if lexical.is_symlink():
                fail("OUT_OF_BOUNDS", "path became a symbolic link while it was being written")
            final_current = _sha256_file(resolved) if resolved.exists() else None
            if final_current != current:
                _conflict(resolved, final_current)
            if expected is None and os.path.lexists(lexical):
                _conflict(resolved, final_current)
            if expected is None:
                try:
                    # Hard-link publication fails if a file appeared after the
                    # last check, so creating a file never replaces new data.
                    os.link(temp_name, resolved)
                except FileExistsError:
                    _conflict(resolved, _sha256_file(resolved))
                os.unlink(temp_name)
            else:
                os.replace(temp_name, resolved)
            temp_name = None
            _fsync_directory(parent)
        finally:
            if temp_name is not None:
                try:
                    os.unlink(temp_name)
                except OSError:
                    pass

    return {
        "path": _display_path(root, lexical),
        "sha256": hashlib.sha256(new_data).hexdigest(),
        "size": len(new_data),
    }


def _encode_text(content: str, encoding: str, line_ending: str) -> bytes:
    text = content
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if line_ending == "crlf":
        text = text.replace("\n", "\r\n")
    data = text.encode("utf-8")
    return b"\xef\xbb\xbf" + data if encoding == "utf-8-bom" else data


def _fsync_directory(directory: Path) -> None:
    if not hasattr(os, "O_DIRECTORY"):
        return
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _search(request: dict[str, Any]) -> dict[str, Any]:
    root, _, directory = _require_bound(request)
    query = _text(request.get("query", ""), "query")
    if not query:
        fail("INVALID_REQUEST", "query must not be empty")
    if not directory.is_dir():
        fail("NOT_DIRECTORY", f"root is not a directory: {directory}")
    matches: list[dict[str, Any]] = []
    for current, dirs, files in os.walk(directory, topdown=True, followlinks=False):
        dirs[:] = [name for name in dirs if name not in IGNORED_DIRECTORIES]
        for name in files:
            if len(matches) >= SEARCH_MATCH_LIMIT:
                break
            candidate = Path(current) / name
            try:
                if candidate.is_symlink() or not candidate.is_file():
                    continue
                resolved_candidate = candidate.resolve(strict=True)
                if not _path_inside(resolved_candidate, root):
                    continue
                candidate = resolved_candidate
                data = _read_raw(candidate, limit=SEARCH_FILE_LIMIT)
                text = data[3:] if data.startswith(b"\xef\xbb\xbf") else data
                if b"\x00" in text:
                    continue
                decoded = text.decode("utf-8", errors="strict")
            except (HelperError, OSError, UnicodeDecodeError):
                continue
            for number, line in enumerate(decoded.splitlines(), start=1):
                if query in line:
                    matches.append({
                        "path": _display_path(root, candidate),
                        "lineNumber": number,
                        "text": line[:4096],
                        "truncated": len(line) > 4096,
                    })
                    if len(matches) >= SEARCH_MATCH_LIMIT:
                        break
        if len(matches) >= SEARCH_MATCH_LIMIT:
            break
    return {"query": query, "matches": matches}


def _dispatch(request: Any) -> dict[str, Any]:
    if not isinstance(request, dict):
        fail("INVALID_REQUEST", "request must be a JSON object")
    operation = request.get("operation")
    if operation == "browse":
        return _browse(request)
    if operation == "list":
        return _list(request)
    if operation == "read":
        return _read(request)
    if operation == "write":
        return _write(request)
    if operation == "stat":
        return _stat(request)
    if operation == "search":
        return _search(request)
    fail("INVALID_REQUEST", "operation must be browse, list, read, write, stat, or search")


def main() -> int:
    line = sys.stdin.readline()
    try:
        if not line.strip():
            fail("INVALID_REQUEST", "stdin did not contain a JSON request")
        request = json.loads(line)
        result = _dispatch(request)
        print(json.dumps({"result": result}, ensure_ascii=True, separators=(",", ":")), flush=True)
        return 0
    except HelperError as exc:
        error: dict[str, Any] = {"code": exc.code, "message": exc.message}
        if exc.current_sha256 is not None or exc.code == "CONFLICT":
            error["currentSha256"] = exc.current_sha256
        print(json.dumps({"error": error}, ensure_ascii=True, separators=(",", ":")), flush=True)
        return 1
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        print(json.dumps({"error": {"code": "INVALID_REQUEST", "message": str(exc)}}, ensure_ascii=True, separators=(",", ":")), flush=True)
        return 1
    except Exception as exc:
        print(json.dumps({"error": {"code": "INTERNAL", "message": str(exc)}}, ensure_ascii=True, separators=(",", ":")), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

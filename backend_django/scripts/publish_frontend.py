#!/usr/bin/env python3
"""Publish MYLLER frontend static files into backend_django/frontend_dist.

Safe by default:
- explicit allowlist
- dry-run mode
- no deletion of unknown destination files
- no overwrite without reporting
- no secrets/.env copying
"""
from __future__ import annotations

import argparse
import filecmp
import hashlib
import re
import shutil
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BASE_DIR.parent
DEFAULT_SRC = REPO_ROOT / "frontend"
DEFAULT_DST = BASE_DIR / "frontend_dist"

# Explicit allowlist (relative to frontend root)
ALLOWED_FILES = {
    "index.html",
}
ALLOWED_DIRS = {
    "admin",
    "assets",
    "checkout",
    "conta",
    "css",
    "galeria",
    "js",
}
# Explicit deny names/patterns (defense in depth)
DENY_NAMES = {
    "node_modules",
    "tests",
    "scripts",
    ".git",
    ".env",
    ".env.local",
    ".env.production",
    "package.json",
    "package-lock.json",
    "eslint.config.js",
    ".htmlvalidate.json",
    ".prettierignore",
    ".prettierrc.json",
    ".stylelintrc.json",
}
DENY_SUFFIXES = {".map"}


def is_denied(rel: Path) -> bool:
    parts = set(rel.parts)
    if parts & DENY_NAMES:
        return True
    if rel.name in DENY_NAMES:
        return True
    if rel.suffix.lower() in DENY_SUFFIXES and rel.name.endswith(".map"):
        # keep only if explicitly needed; currently no source maps in frontend
        return True
    return False


def iter_allowed_files(src: Path):
    for name in sorted(ALLOWED_FILES):
        p = src / name
        if p.is_file():
            rel = Path(name)
            if not is_denied(rel):
                yield rel
    for name in sorted(ALLOWED_DIRS):
        root = src / name
        if not root.is_dir():
            continue
        for p in sorted(root.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(src)
            if is_denied(rel):
                continue
            # allow only files inside allowlisted top dirs
            if rel.parts[0] not in ALLOWED_DIRS:
                continue
            yield rel


def same_file(src: Path, dst: Path) -> bool:
    if not dst.exists() or not dst.is_file():
        return False
    if src.stat().st_size != dst.stat().st_size:
        return False
    return filecmp.cmp(src, dst, shallow=False)


# ---------------------------------------------------------------- versões
# A CDN da Cube guarda .js/.css no navegador por 4 horas, mesmo com no-cache.
# Cada referência local a .js/.css ganha ?v=<hash do conteúdo>: arquivo novo,
# endereço novo. O hash de um arquivo inclui as referências já carimbadas dos
# que ele importa, então uma mudança num módulo muda também quem o importa.
_JS_IMPORT = re.compile(r"""((?:\bfrom|\bimport)\s*\(?\s*)(['"])(\.{1,2}/[^'"?#]+\.m?js)(?:\?v=[0-9a-f]+)?\2""")
_CSS_IMPORT = re.compile(r"""(@import\s+url\(\s*)(['"]?)(\.{1,2}/[^'")?#]+\.css)(?:\?v=[0-9a-f]+)?\2(\s*\))""")
_HTML_REF = re.compile(r"""(\b(?:src|href)=)(["'])((?!https?:|//|data:)[^"'?#]+\.(?:m?js|css))(?:\?v=[0-9a-f]+)?\2""")


def _read(path: Path) -> str:
    return path.read_bytes().decode("utf-8")  # mantém CRLF/LF como está


def _write(path: Path, text: str) -> None:
    path.write_bytes(text.encode("utf-8"))


def _resolve(dst: Path, base_file: Path, ref: str) -> Path:
    if ref.startswith("/"):
        return (dst / ref.lstrip("/")).resolve()
    return (base_file.parent / ref).resolve()


def stamp_versions(dst: Path) -> list[str]:
    """Carimba ?v=hash nas referências locais; devolve os arquivos alterados."""
    memo: dict[Path, str] = {}
    changed: list[str] = []
    visiting: set[Path] = set()

    def stamped_text(path: Path) -> str:
        text = _read(path)
        pattern = _JS_IMPORT if path.suffix in (".js", ".mjs") else _CSS_IMPORT

        def repl(m):
            target = _resolve(dst, path, m.group(3))
            if not target.is_file():
                return m.group(0)
            tail = m.group(4) if pattern is _CSS_IMPORT else ""
            return f"{m.group(1)}{m.group(2)}{m.group(3)}?v={version(target)}{m.group(2)}{tail}"
        return pattern.sub(repl, text)

    def version(path: Path) -> str:
        if path in memo:
            return memo[path]
        if path in visiting:  # import circular: usa o conteúdo cru
            return hashlib.sha256(path.read_bytes()).hexdigest()[:10]
        visiting.add(path)
        text = stamped_text(path)
        visiting.discard(path)
        if text != _read(path):
            _write(path, text)
            changed.append(path.relative_to(dst).as_posix())
        memo[path] = hashlib.sha256(text.encode("utf-8")).hexdigest()[:10]
        return memo[path]

    for code in sorted(list(dst.rglob("*.js")) + list(dst.rglob("*.mjs")) + list(dst.rglob("*.css"))):
        version(code.resolve())
    for html in sorted(dst.rglob("*.html")):
        text = _read(html)

        def html_repl(m, html=html):
            target = _resolve(dst, html, m.group(3))
            if not target.is_file():
                return m.group(0)
            return f"{m.group(1)}{m.group(2)}{m.group(3)}?v={version(target.resolve())}{m.group(2)}"
        new = _HTML_REF.sub(html_repl, text)
        if new != text:
            _write(html, new)
            changed.append(html.relative_to(dst).as_posix())
    return changed


def _strip_versions(text: str) -> str:
    return re.sub(r"\?v=[0-9a-f]{10}(?=['\")])", "", text)


def same_published(src: Path, dst: Path) -> bool:
    """Igual ao fonte, desconsiderando os carimbos ?v= do destino."""
    if same_file(src, dst):
        return True
    if src.suffix not in (".js", ".mjs", ".css", ".html") or not dst.is_file():
        return False
    try:
        return _strip_versions(_read(dst)) == _read(src)
    except UnicodeDecodeError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Publish frontend files to backend_django/frontend_dist")
    parser.add_argument("--dry-run", action="store_true", help="Report actions without copying")
    parser.add_argument("--src", default=str(DEFAULT_SRC), help="Source frontend directory")
    parser.add_argument("--dst", default=str(DEFAULT_DST), help="Destination publish directory")
    args = parser.parse_args()

    src = Path(args.src).resolve()
    dst = Path(args.dst).resolve()

    if not src.exists():
        print(f"ERROR: source not found: {src}")
        return 2
    if dst.exists() and not dst.is_dir():
        print(f"ERROR: destination exists and is not a directory: {dst}")
        return 2

    allowed = list(iter_allowed_files(src))
    copied = []
    updated = []
    unchanged = []
    conflicts = []
    ignored = []

    # detect ignored top-level entries for report
    for child in sorted(src.iterdir()):
        rel = Path(child.name)
        if child.is_file() and child.name not in ALLOWED_FILES:
            ignored.append(str(rel))
        if child.is_dir() and child.name not in ALLOWED_DIRS:
            ignored.append(str(rel) + "/")

    for rel in allowed:
        s = src / rel
        d = dst / rel
        if d.exists() and d.is_dir():
            conflicts.append(f"{rel} (destination is directory)")
            continue
        if d.exists():
            if same_published(s, d):
                unchanged.append(str(rel))
            else:
                updated.append(str(rel))
                if not args.dry_run:
                    d.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(s, d)
        else:
            copied.append(str(rel))
            if not args.dry_run:
                d.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(s, d)

    stamped = [] if args.dry_run else stamp_versions(dst)

    # unknown destination files (not deleted)
    unknown = []
    if dst.exists():
        allowed_set = {str(r).replace("\\", "/") for r in allowed}
        for p in sorted(dst.rglob("*")):
            if p.is_file():
                rel = p.relative_to(dst).as_posix()
                if rel not in allowed_set:
                    unknown.append(rel)

    mode = "DRY-RUN" if args.dry_run else "APPLY"
    print(f"[{mode}] Frontend publish")
    print(f"source: {src}")
    print(f"dest:   {dst}")
    print(f"allowed_files: {len(allowed)}")
    print(f"copied:   {len(copied)}")
    print(f"updated:  {len(updated)}")
    print(f"unchanged:{len(unchanged)}")
    print(f"conflicts:{len(conflicts)}")
    print(f"ignored_top_level:{len(ignored)}")
    print(f"unknown_dest_files(not deleted):{len(unknown)}")
    print(f"version_stamped:{len(stamped)}")

    def show(label, items, limit=20):
        if not items:
            return
        print(f"-- {label} (showing up to {limit})")
        for item in items[:limit]:
            print(f"  {item}")
        if len(items) > limit:
            print(f"  ... +{len(items)-limit} more")

    show("copied", copied)
    show("updated", updated)
    show("conflicts", conflicts)
    show("ignored_top_level", ignored)
    show("unknown_dest_files", unknown)

    return 1 if conflicts else 0


if __name__ == "__main__":
    raise SystemExit(main())

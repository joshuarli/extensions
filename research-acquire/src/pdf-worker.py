"""Read one PDF from stdin under the Node caller's seccomp filter."""

import hashlib
import io
import json
import logging
import os
from pathlib import Path
import resource
import sys


class ParseWarnings(logging.Handler):
    found = False

    def emit(self, _record):
        self.found = True


def extract(package, source_hash, version, input_limit, page_limit, text_limit):
    # Check the installed source before importing it. Python uses a fresh
    # pycache prefix and -B, so installed bytecode is never loaded.
    digest = hashlib.sha256()
    for file in sorted(package.rglob("*.py")):
        digest.update(file.relative_to(package).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(file.read_bytes()).digest())
    if digest.hexdigest() != source_hash:
        return {"status": "failed", "reason": "extractor-integrity"}

    sys.path.append(str(package.parent))
    from pypdf import PdfReader, __file__ as loaded_from, __version__
    from pypdf.errors import DependencyError, LimitReachedError

    if Path(loaded_from).resolve() != package / "__init__.py" or __version__ != version:
        return {"status": "failed", "reason": "extractor-integrity"}
    # Keep optional decoders and other site packages out of PDF processing.
    sys.path.pop()
    warnings = ParseWarnings(logging.WARNING)
    logger = logging.getLogger("pypdf")
    logger.addHandler(warnings)
    logger.propagate = False

    pdf = sys.stdin.buffer.read(input_limit + 1)
    if len(pdf) > input_limit:
        return {"status": "over-budget", "reason": "input-bytes"}
    try:
        reader = PdfReader(io.BytesIO(pdf), strict=True)
        if reader.is_encrypted:
            return {"status": "unsupported", "reason": "encrypted"}
        if len(reader.pages) > page_limit:
            return {"status": "over-budget", "reason": "pages"}
        pages = []
        text_bytes = max(0, len(reader.pages) - 1) * 2
        for page in reader.pages:
            text = page.extract_text().strip()
            text_bytes += len(text.encode("utf-8", errors="strict"))
            if text_bytes > text_limit:
                return {"status": "over-budget", "reason": "text-bytes"}
            pages.append({"text": text, "raster": not text and paints_raster(page)})
        if warnings.found:
            return {"status": "failed", "reason": "parser-warning"}
        return {"status": "pages", "pages": pages}
    except (LimitReachedError, MemoryError, RecursionError):
        return {"status": "over-budget", "reason": "worker-limit"}
    except (DependencyError, NotImplementedError):
        return {"status": "unsupported", "reason": "unsupported-feature"}
    except Exception:
        # PDF/parser-controlled diagnostics may include source content.
        return {"status": "failed", "reason": "parse"}


def paints_raster(page):
    # Inspect direct XObject and inline paint operators without decoding images.
    content = page.get_contents()
    if content is None:
        return False
    resources = page.get("/Resources")
    objects = None if resources is None else resources.get_object().get("/XObject")
    for operands, operator in content.operations:
        if operator == b"INLINE IMAGE":
            return True
        if operator == b"Do" and objects is not None and operands:
            image = objects.get_object().get(operands[0])
            if image is not None and image.get_object().get("/Subtype") == "/Image":
                return True
    return False


def enforce_read_only(event, args):
    if event == "open":
        file, _, flags = args
        if flags & (os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_TRUNC):
            raise PermissionError("PDF worker file write denied")
        if not isinstance(file, int) and not Path(os.fsdecode(file)).resolve().is_relative_to(RUNTIME_LIB):
            raise PermissionError("PDF worker read outside runtime denied")
    if event in {
        "os.chmod", "os.chown", "os.exec", "os.link", "os.mkdir", "os.posix_spawn",
        "os.remove", "os.rename", "os.rmdir", "os.symlink", "os.system", "os.truncate",
        "subprocess.Popen",
    }:
        raise PermissionError("PDF worker filesystem mutation or subprocess denied")


if __name__ == "__main__":
    RUNTIME_LIB = Path(sys.base_prefix).resolve() / "lib"
    package, source_hash, version, input_limit, page_limit, text_limit = sys.argv[1:]
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (384 * 1024 * 1024, 384 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (3, 4))
    sys.addaudithook(enforce_read_only)
    print(json.dumps(extract(
        Path(package).resolve(), source_hash, version, int(input_limit), int(page_limit), int(text_limit),
    ), ensure_ascii=False))

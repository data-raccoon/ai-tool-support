# AGENTS.md — pdf-crop

Project-local rules for agents working in this directory. Repo-level
conventions (see the repo root `README.md`) apply additionally.

## Project shape

- Single-file Python tool: `crop_pdf.py`. Zero runtime dependencies — standard
  library only (`argparse`, `re`, `dataclasses`, `pathlib`).
- Tests: `test_crop_pdf.py` using `unittest`. Run with:
  ```powershell
  & "$env:USERPROFILE\.venvs\all\Scripts\python.exe" test_crop_pdf.py
  ```
- The tool writes **incremental PDF updates**: it appends revised objects and a
  new xref section to the original bytes. The source file is never modified.
  This means the output PDF contains both original and updated objects — PDF
  readers resolve the latest via the xref chain (`/Prev`).

## Non-negotiables when changing `crop_pdf.py`

1. **Zero runtime dependencies.** Do not add `import` statements for
   third-party packages. The tool must run with a bare Python installation.
2. **Source PDF is never modified.** The tool reads source bytes and writes a
   new file. `crop_pdf` raises if source and target resolve to the same path.
   Do not add in-place editing.
3. **This is a visual crop, not secure redaction.** Content outside the
   CropBox remains in the PDF content stream. Do not add features that imply
   secure removal of hidden content. Document this limitation in the README.
4. **All tests must pass.** After any edit, run `test_crop_pdf.py`. The test
   suite includes a minimal 2-page PDF fixture built inline — keep it valid.
5. **Crop coordinates are validated** against the page's MediaBox dimensions.
   Do not remove bounds checking — silently producing out-of-bounds CropBoxes
   creates corrupted PDFs.

## Conventions

- Python 3.10+ (uses `from __future__ import annotations` and
  `tuple[float, ...]` syntax).
- CLI entry point is `main()` with `argparse`; the module is importable for
  testing (no side effects on import).
- Error messages are descriptive and include the offending value (e.g.
  `f"source page {n} is outside the PDF"`).

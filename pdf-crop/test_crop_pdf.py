"""Tests for crop_pdf.py — dependency-free PDF page cropping."""

from __future__ import annotations

import argparse
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from crop_pdf import (
    CropSelection,
    crop_pdf,
    page_dimensions,
    page_tree_info,
    parse_selection,
    updated_page_object,
)


# ---------------------------------------------------------------------------
# Minimal valid PDF fixture (2 pages, letter size 612x792)
# ---------------------------------------------------------------------------

def build_minimal_pdf() -> bytes:
    """Build a minimal 2-page PDF with correct xref offsets."""
    objects: list[bytes] = []

    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>")
    objects.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")
    objects.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")

    result = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(result))
        result += f"{i} 0 obj\n".encode("ascii") + body + b"\nendobj\n"

    xref_offset = len(result)
    result += b"xref\n"
    result += f"0 {len(objects) + 1}\n".encode("ascii")
    result += b"0000000000 65535 f \n"
    for offset in offsets:
        result += f"{offset:010d} 00000 n \n".encode("ascii")
    result += b"trailer\n"
    result += f"<< /Size {len(objects) + 1} /Root 1 0 R >>\n".encode("ascii")
    result += b"startxref\n"
    result += f"{xref_offset}\n".encode("ascii")
    result += b"%%EOF\n"
    return bytes(result)


MINIMAL_PDF = build_minimal_pdf()


# ---------------------------------------------------------------------------
# parse_selection
# ---------------------------------------------------------------------------

class ParseSelectionTests(unittest.TestCase):
    def test_valid_basic(self) -> None:
        result = parse_selection("2:216,18,396,270")
        self.assertEqual(result.source_page, 2)
        self.assertEqual(result.box, (216.0, 18.0, 396.0, 270.0))

    def test_valid_with_spaces(self) -> None:
        result = parse_selection("1:0, 0, 100, 200")
        self.assertEqual(result.source_page, 1)
        self.assertEqual(result.box, (0.0, 0.0, 100.0, 200.0))

    def test_valid_floats(self) -> None:
        result = parse_selection("3:10.5,20.25,30.75,40.0")
        self.assertEqual(result.source_page, 3)
        self.assertEqual(result.box, (10.5, 20.25, 30.75, 40.0))

    def test_missing_colon(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("2,216,18,396,270")

    def test_non_integer_page(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("abc:0,0,100,100")

    def test_wrong_coordinate_count(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:0,0,100")

    def test_too_many_coordinates(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:0,0,100,100,200")

    def test_zero_page(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("0:0,0,100,100")

    def test_negative_page(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("-1:0,0,100,100")

    def test_zero_width(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:100,0,100,200")

    def test_negative_width(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:200,0,100,200")

    def test_zero_height(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:0,100,100,100")

    def test_non_numeric_coordinate(self) -> None:
        with self.assertRaises(argparse.ArgumentTypeError):
            parse_selection("1:0,abc,100,200")


# ---------------------------------------------------------------------------
# page_dimensions
# ---------------------------------------------------------------------------

class PageDimensionsTests(unittest.TestCase):
    def test_standard_letter(self) -> None:
        body = b"<< /Type /Page /MediaBox [0 0 612 792] >>"
        width, height = page_dimensions(body)
        self.assertEqual(width, 612.0)
        self.assertEqual(height, 792.0)

    def test_non_zero_origin(self) -> None:
        body = b"<< /MediaBox [10 20 310 420] >>"
        width, height = page_dimensions(body)
        self.assertEqual(width, 300.0)
        self.assertEqual(height, 400.0)

    def test_missing_mediabox(self) -> None:
        with self.assertRaises(ValueError, msg="page MediaBox was not found"):
            page_dimensions(b"<< /Type /Page >>")


# ---------------------------------------------------------------------------
# page_tree_info
# ---------------------------------------------------------------------------

class PageTreeInfoTests(unittest.TestCase):
    def test_extracts_tree_and_pages(self) -> None:
        tree_number, page_objects = page_tree_info(MINIMAL_PDF)
        self.assertEqual(tree_number, 2)
        self.assertEqual(page_objects, [3, 4])

    def test_missing_pages_reference(self) -> None:
        with self.assertRaises(ValueError):
            page_tree_info(b"%PDF-1.4\nno pages here\n%%EOF")


# ---------------------------------------------------------------------------
# updated_page_object
# ---------------------------------------------------------------------------

class UpdatedPageObjectTests(unittest.TestCase):
    def test_inserts_cropbox_when_absent(self) -> None:
        data = MINIMAL_PDF
        result = updated_page_object(data, 3, (100.0, 100.0, 500.0, 700.0))
        self.assertIn(b"/CropBox [ 100 100 500 700 ]", result)
        self.assertIn(b"/MediaBox [0 0 612 792]", result)

    def test_replaces_existing_cropbox(self) -> None:
        # Build a PDF where page 3 already has a CropBox
        objects: list[bytes] = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [0 0 300 400] >>",
        ]
        data = bytearray(b"%PDF-1.4\n")
        offsets: list[int] = []
        for i, body in enumerate(objects, start=1):
            offsets.append(len(data))
            data += f"{i} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
        xref_offset = len(data)
        data += b"xref\n0 4\n0000000000 65535 f \n"
        for offset in offsets:
            data += f"{offset:010d} 00000 n \n".encode("ascii")
        data += b"trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n"
        data += f"{xref_offset}\n".encode("ascii") + b"%%EOF\n"

        result = updated_page_object(bytes(data), 3, (50.0, 50.0, 200.0, 300.0))
        self.assertIn(b"/CropBox [ 50 50 200 300 ]", result)
        self.assertNotIn(b"/CropBox [0 0 300 400]", result)

    def test_crop_outside_bounds_x(self) -> None:
        with self.assertRaises(ValueError, msg="outside the page bounds"):
            updated_page_object(MINIMAL_PDF, 3, (0.0, 0.0, 9999.0, 100.0))

    def test_crop_outside_bounds_y(self) -> None:
        with self.assertRaises(ValueError, msg="outside the page bounds"):
            updated_page_object(MINIMAL_PDF, 3, (0.0, 0.0, 100.0, 9999.0))

    def test_crop_negative_origin(self) -> None:
        with self.assertRaises(ValueError, msg="outside the page bounds"):
            updated_page_object(MINIMAL_PDF, 3, (-10.0, 0.0, 100.0, 100.0))

    def test_object_not_found(self) -> None:
        with self.assertRaises(ValueError, msg="PDF object 99 was not found"):
            updated_page_object(MINIMAL_PDF, 99, (0.0, 0.0, 100.0, 100.0))


# ---------------------------------------------------------------------------
# crop_pdf — end-to-end
# ---------------------------------------------------------------------------

class CropPdfEndToEndTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.source_path = Path(self.tmpdir.name) / "source.pdf"
        self.source_path.write_bytes(MINIMAL_PDF)
        self.target_path = Path(self.tmpdir.name) / "output.pdf"

    def test_single_crop(self) -> None:
        crop_pdf(
            self.source_path,
            self.target_path,
            [CropSelection(1, (100.0, 100.0, 500.0, 700.0))],
        )
        result = self.target_path.read_bytes()
        # Original content preserved (incremental update)
        self.assertTrue(result.startswith(MINIMAL_PDF))
        # New page tree with Count 1
        self.assertIn(b"/Count 1", result)
        # CropBox applied
        self.assertIn(b"/CropBox [ 100 100 500 700 ]", result)

    def test_multiple_crops_from_different_pages(self) -> None:
        crop_pdf(
            self.source_path,
            self.target_path,
            [
                CropSelection(1, (0.0, 0.0, 306.0, 792.0)),
                CropSelection(2, (306.0, 0.0, 612.0, 792.0)),
            ],
        )
        result = self.target_path.read_bytes()
        self.assertIn(b"/Count 2", result)
        self.assertIn(b"/CropBox [ 0 0 306 792 ]", result)
        self.assertIn(b"/CropBox [ 306 0 612 792 ]", result)

    def test_source_file_unchanged(self) -> None:
        original = self.source_path.read_bytes()
        crop_pdf(
            self.source_path,
            self.target_path,
            [CropSelection(1, (0.0, 0.0, 100.0, 100.0))],
        )
        self.assertEqual(self.source_path.read_bytes(), original)

    def test_same_source_and_target_rejected(self) -> None:
        with self.assertRaises(ValueError, msg="source and output must be different"):
            crop_pdf(
                self.source_path,
                self.source_path,
                [CropSelection(1, (0.0, 0.0, 100.0, 100.0))],
            )

    def test_page_out_of_range(self) -> None:
        with self.assertRaises(ValueError, msg="outside the PDF"):
            crop_pdf(
                self.source_path,
                self.target_path,
                [CropSelection(99, (0.0, 0.0, 100.0, 100.0))],
            )

    def test_duplicate_page_selection(self) -> None:
        with self.assertRaises(ValueError, msg="selected more than once"):
            crop_pdf(
                self.source_path,
                self.target_path,
                [
                    CropSelection(1, (0.0, 0.0, 100.0, 100.0)),
                    CropSelection(1, (200.0, 200.0, 300.0, 300.0)),
                ],
            )

    def test_crop_outside_page_bounds(self) -> None:
        with self.assertRaises(ValueError, msg="outside the page bounds"):
            crop_pdf(
                self.source_path,
                self.target_path,
                [CropSelection(1, (0.0, 0.0, 9999.0, 9999.0))],
            )

    def test_output_is_valid_pdf(self) -> None:
        crop_pdf(
            self.source_path,
            self.target_path,
            [CropSelection(1, (100.0, 100.0, 500.0, 700.0))],
        )
        result = self.target_path.read_bytes()
        # Should still have valid PDF header and EOF marker
        self.assertTrue(result.startswith(b"%PDF-"))
        self.assertTrue(result.rstrip().endswith(b"%%EOF"))
        # Incremental update: original objects preserved, updated versions appended.
        # The updated page tree (Count 1) and CropBox must appear in the appended section.
        self.assertIn(b"/Count 1", result)
        self.assertIn(b"/CropBox [ 100 100 500 700 ]", result)
        # The incremental update must have its own xref and startxref
        self.assertEqual(result.count(b"startxref"), 2)

    def test_creates_parent_directories(self) -> None:
        nested_target = Path(self.tmpdir.name) / "a" / "b" / "output.pdf"
        crop_pdf(
            self.source_path,
            nested_target,
            [CropSelection(1, (0.0, 0.0, 100.0, 100.0))],
        )
        self.assertTrue(nested_target.exists())


if __name__ == "__main__":
    unittest.main()

"""Create visually cropped PDF pages without modifying the source PDF.

The utility is intentionally dependency-free. It writes an incremental PDF
update that changes the page tree and page CropBox values, so the original
content remains available in the source file and the source is never changed.
This is suitable for separating card sheets, not for secure redaction.
"""

from __future__ import annotations

import argparse
import re
from dataclasses import dataclass
from pathlib import Path


OBJECT_PATTERN = rb"^%d 0 obj\r?\n(.*?)\r?\nendobj"
REFERENCE_PATTERN = rb"(\d+)\s+0\s+R"


@dataclass(frozen=True)
class CropSelection:
    source_page: int
    box: tuple[float, float, float, float]


def parse_selection(value: str) -> CropSelection:
    try:
        page_text, box_text = value.split(":", 1)
        page = int(page_text)
        coordinates = tuple(float(part.strip()) for part in box_text.split(","))
    except (ValueError, TypeError):
        raise argparse.ArgumentTypeError(
            "expected PAGE:X0,Y0,X1,Y1, for example 2:216,18,396,270"
        ) from None

    if page < 1 or len(coordinates) != 4:
        raise argparse.ArgumentTypeError(
            "expected a positive page number and four crop coordinates"
        )
    x0, y0, x1, y1 = coordinates
    if not (x0 < x1 and y0 < y1):
        raise argparse.ArgumentTypeError("crop coordinates must have positive width and height")
    return CropSelection(page, (x0, y0, x1, y1))


def get_object(data: bytes, object_number: int) -> tuple[re.Match[bytes], bytes]:
    match = re.search(
        OBJECT_PATTERN % object_number,
        data,
        re.MULTILINE | re.DOTALL,
    )
    if not match:
        raise ValueError(f"PDF object {object_number} was not found")
    return match, match.group(1)


def parse_number(data: bytes, pattern: bytes, description: str) -> int:
    match = re.search(pattern, data)
    if not match:
        raise ValueError(f"{description} was not found")
    return int(match.group(1))


def page_tree_info(data: bytes) -> tuple[int, list[int]]:
    tree_number = parse_number(data, rb"/Pages\s+(\d+)\s+0\s+R", "page tree reference")
    _, tree_body = get_object(data, tree_number)
    kids_match = re.search(rb"/Kids\s*\[([^]]*)\]", tree_body)
    if not kids_match:
        raise ValueError("page tree Kids array was not found")
    page_objects = [
        int(match.group(1))
        for match in re.finditer(REFERENCE_PATTERN, kids_match.group(1))
    ]
    if not page_objects:
        raise ValueError("page tree contains no page objects")
    return tree_number, page_objects


def page_dimensions(page_body: bytes) -> tuple[float, float]:
    match = re.search(
        rb"/MediaBox\s*\[\s*([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s*\]",
        page_body,
    )
    if not match:
        raise ValueError("page MediaBox was not found")
    x0, y0, x1, y1 = (float(value) for value in match.groups())
    return x1 - x0, y1 - y0


def updated_page_object(data: bytes, object_number: int, box: tuple[float, ...]) -> bytes:
    _, body = get_object(data, object_number)
    width, height = page_dimensions(body)
    x0, y0, x1, y1 = box
    if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
        raise ValueError(
            f"crop box {box} is outside the page bounds 0,0,{width:g},{height:g}"
        )

    crop_text = "/CropBox [ " + " ".join(f"{value:g}" for value in box) + " ]"
    crop_bytes = crop_text.encode("ascii")
    if re.search(rb"/CropBox\s*\[[^]]*\]", body):
        body = re.sub(rb"/CropBox\s*\[[^]]*\]", crop_bytes, body, count=1)
    else:
        media_match = re.search(rb"/MediaBox\s*\[[^]]*\]", body)
        if not media_match:
            raise ValueError(f"page object {object_number} has no MediaBox")
        body = body[: media_match.start()] + crop_bytes + b" " + body[media_match.start() :]
    return (
        f"{object_number} 0 obj\n".encode("ascii")
        + body
        + b"\nendobj"
    )


def updated_page_tree(data: bytes, tree_number: int, page_objects: list[int]) -> bytes:
    _, body = get_object(data, tree_number)
    body = re.sub(rb"/Count\s+\d+", f"/Count {len(page_objects)}".encode("ascii"), body, count=1)
    kids = b"/Kids [ " + b" ".join(f"{number} 0 R".encode("ascii") for number in page_objects) + b" ]"
    if not re.search(rb"/Kids\s*\[[^]]*\]", body):
        raise ValueError("page tree Kids array was not found")
    body = re.sub(rb"/Kids\s*\[[^]]*\]", kids, body, count=1)
    return f"{tree_number} 0 obj\n".encode("ascii") + body + b"\nendobj"


def append_incremental_update(
    source: bytes,
    objects: list[tuple[int, bytes]],
    xref_size: int,
    previous_xref: int,
) -> bytes:
    result = source + b"\n"
    offsets: list[tuple[int, int]] = []
    for object_number, object_bytes in objects:
        offsets.append((object_number, len(result)))
        result += object_bytes + b"\n"

    xref_offset = len(result)
    xref = bytearray(b"xref\n")
    for object_number, offset in sorted(offsets):
        xref += f"{object_number} 1\n{offset:010d} 00000 n \n".encode("ascii")
    xref += (
        b"trailer\n<< /Size "
        + str(xref_size).encode("ascii")
        + b" /Root 1 0 R /Prev "
        + str(previous_xref).encode("ascii")
        + b" >>\nstartxref\n"
        + str(xref_offset).encode("ascii")
        + b"\n%%EOF\n"
    )
    return result + bytes(xref)


def crop_pdf(source_path: Path, target_path: Path, selections: list[CropSelection]) -> None:
    if source_path.resolve() == target_path.resolve():
        raise ValueError("source and output must be different files")
    source = source_path.read_bytes()
    tree_number, page_objects = page_tree_info(source)
    xref_size = parse_number(source, rb"trailer\s*<<[^>]*?/Size\s+(\d+)", "xref size")
    previous_xref = parse_number(source, rb"startxref\s+(\d+)\s+%%EOF\s*$", "previous xref offset")

    selected_page_objects: list[int] = []
    updated_pages: list[tuple[int, bytes]] = []
    for selection in selections:
        if selection.source_page > len(page_objects):
            raise ValueError(f"source page {selection.source_page} is outside the PDF")
        object_number = page_objects[selection.source_page - 1]
        if object_number in selected_page_objects:
            raise ValueError(f"source page {selection.source_page} was selected more than once")
        selected_page_objects.append(object_number)
        updated_pages.append((object_number, updated_page_object(source, object_number, selection.box)))

    objects = [(tree_number, updated_page_tree(source, tree_number, selected_page_objects))]
    objects.extend(updated_pages)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_bytes(append_incremental_update(source, objects, xref_size, previous_xref))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_pdf", type=Path)
    parser.add_argument("output_pdf", type=Path)
    parser.add_argument(
        "--crop",
        dest="selections",
        action="append",
        type=parse_selection,
        required=True,
        metavar="PAGE:X0,Y0,X1,Y1",
        help="page crop in PDF points, measured from the bottom-left; repeat for each output page",
    )
    args = parser.parse_args()
    crop_pdf(args.source_pdf, args.output_pdf, args.selections)
    print(args.output_pdf)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# pdf-crop

A small, dependency-free Python tool for separating visually distinct regions
from PDF pages. It writes a new PDF with the selected source pages and
CropBoxes while leaving the source PDF untouched.

## How it works

The tool writes an **incremental PDF update**: it appends revised page tree and
page objects plus a new xref section to the original bytes. The source file is
never modified. PDF readers resolve the latest object versions via the xref
chain.

The crop coordinates are PDF points measured from the bottom-left corner. Each
`--crop` argument creates one output page, in the order supplied.

> **This is a visual crop, not secure redaction.** Content outside the CropBox
> remains in the underlying PDF content stream. Use a true redaction workflow
> when hidden data must be removed.

## Requirements

- Python 3.10+
- No third-party dependencies

## Usage

```
python crop_pdf.py SOURCE.pdf OUTPUT.pdf --crop "PAGE:X0,Y0,X1,Y1" [--crop "PAGE:X0,Y0,X1,Y1" ...]
```

Repeat `--crop` once for each output page; pages appear in the output in the
same order as the arguments.

### Example

Split a 2-up card sheet (letter size, 612×792 pt) into left and right halves:

```powershell
python crop_pdf.py source.pdf result.pdf `
  --crop "1:0,0,306,792" `
  --crop "1:306,0,612,792"
```

## Measuring crop coordinates

The measurement process uses the PDF's point coordinate system as the source of
truth, with rendered images used for visual confirmation:

1. Read the page dimensions and existing boxes:

   ```powershell
   pdfinfo -box path\to\source.pdf
   ```

   `MediaBox` is normally the full page. Crop coordinates must stay inside its
   width and height.

2. Render the page at a known resolution and inspect the PNG for card edges,
   divider lines, and margins:

   ```powershell
   pdftoppm -f PAGE -l PAGE -png -r 144 path\to\source.pdf measure
   ```

   At 144 DPI, one PDF point is two rendered pixels. If a boundary is found at
   pixel position `p`, convert it to points with `p * 72 / DPI`.

3. Convert the image's top-left pixel coordinates to PDF's bottom-left
   coordinates. For a page of height `H` points and rendered height `R` pixels:

   ```text
   x0 = left_px   * HORIZONTAL_SCALE
   x1 = right_px  * HORIZONTAL_SCALE
   y0 = (R - bottom_px) * VERTICAL_SCALE
   y1 = (R - top_px)    * VERTICAL_SCALE
   scale = 72 / DPI
   ```

   Use the page width for `HORIZONTAL_SCALE` when the render is non-square, and
   the page height for `VERTICAL_SCALE`.

4. Optionally cross-check text positions in PDF points:

   ```powershell
   pdftotext -f PAGE -l PAGE -bbox-layout path\to\source.pdf measure.html
   ```

   The bbox output uses a top-left y origin, so convert its `yMin` and `yMax`
   with `pdf_y = page_height - bbox_y` before using those values in a CropBox.

5. Run the tool with the measured boxes, then render the result with
   `-cropbox`. Adjust the box if any border, footer, or neighboring content is
   clipped or visible.

## Verifying output

Render with Poppler's CropBox option so the visible output matches a PDF viewer:

```powershell
pdfinfo output.pdf
pdftoppm -cropbox -png output.pdf result
```

Inspect every rendered output page for clipped borders, text, or neighboring
content before delivery.

## Tests

```powershell
python test_crop_pdf.py
```

## License

MIT — see [LICENSE](LICENSE).

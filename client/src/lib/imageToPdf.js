// Turns an attached image (photo, screenshot, scanned sketch) into a one-page
// PDF in the browser, so the Mark Up workspace can treat it like any other
// uploaded drawing — the server, marks, rotation and export only handle PDFs.

let pdfLibPromise;
const loadPdfLib = () => (pdfLibPromise ||= import("pdf-lib"));

// Longest page side in points (≈ 24in, a bit over A2): big photos are shown
// on a page no larger than this, but the image keeps its full resolution.
const MAX_PAGE_PT = 1728;
// Small images (icons, tiny screenshots) still get a usable page.
const MIN_PAGE_PT = 300;

/**
 * Renders the image through a canvas (which applies a phone photo's EXIF
 * rotation, and reads GIF/WebP that pdf-lib can't embed) and returns a File
 * holding a one-page PDF sized to the image, named "<image name>.pdf".
 */
export async function imageFileToPdf(file) {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  const isJpeg = /jpe?g/i.test(file.type || "") || /\.jpe?g$/i.test(file.name || "");
  if (isJpeg) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, isJpeg ? "image/jpeg" : "image/png", 0.92));
  if (!blob) throw new Error(`Couldn't read image "${file.name || "image"}".`);
  const bytes = new Uint8Array(await blob.arrayBuffer());

  const { PDFDocument } = await loadPdfLib();
  const pdfDoc = await PDFDocument.create();
  const img = isJpeg ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
  const long = Math.max(img.width, img.height);
  const fit = Math.min(MAX_PAGE_PT, Math.max(MIN_PAGE_PT, long)) / long;
  const w = img.width * fit;
  const h = img.height * fit;
  const page = pdfDoc.addPage([w, h]);
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  const base = (file.name || "image").replace(/\.[^.]+$/, "") || "image";
  pdfDoc.setTitle(base);
  const pdfBytes = await pdfDoc.save();
  return new File([pdfBytes], `${base}.pdf`, { type: "application/pdf" });
}

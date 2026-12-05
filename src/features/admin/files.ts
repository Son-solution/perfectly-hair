import "server-only";
import sharp from "sharp";

/**
 * Upload checks shared by documents, photos and website media. The file type is determined
 * from the file CONTENT (magic bytes), never from the name or the browser's MIME claim.
 * Images are re-encoded: this strips EXIF/GPS metadata and any embedded payload.
 */
export type Detected = "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | null;

export function detectType(buf: Buffer): Detected {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Rejects active PDF content (JavaScript, auto actions, embedded files) – documents must be passive. */
export function pdfLooksActive(buf: Buffer): boolean {
  const head = buf.toString("latin1");
  return /\/(JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|RichMedia|XFA)\b/.test(head);
}

/** Re-encodes an image as WebP (rotation from EXIF applied, metadata removed). */
export async function toWebp(buf: Buffer, opts: { maxWidth: number; maxHeight: number; square?: boolean; quality?: number }) {
  let img = sharp(buf, { failOn: "error", limitInputPixels: 40_000_000 }).rotate();
  img = opts.square
    ? img.resize(opts.maxWidth, opts.maxWidth, { fit: "cover", position: "attention" })
    : img.resize(opts.maxWidth, opts.maxHeight, { fit: "inside", withoutEnlargement: true });
  const { data, info } = await img.webp({ quality: opts.quality ?? 82, effort: 4 }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, size: data.length };
}

export async function readUpload(file: FormDataEntryValue | null, maxBytes: number): Promise<{ buf: Buffer; name: string } | { error: string }> {
  if (!file || typeof file === "string") return { error: "Bitte eine Datei auswählen." };
  if (file.size <= 0) return { error: "Die Datei ist leer." };
  if (file.size > maxBytes) return { error: `Die Datei ist zu groß (max. ${Math.round(maxBytes / 1048576)} MB).` };
  return { buf: Buffer.from(await file.arrayBuffer()), name: file.name };
}

import "server-only";
import { createHash } from "node:crypto";

/**
 * Server-side checks for an uploaded CV. The file is treated as untrusted:
 *  - size 1 byte … 5 MB
 *  - declared type application/pdf (browser value, not trusted on its own)
 *  - real file signature "%PDF-" at offset 0 and an end-of-file marker
 *  - heuristic for active content (JavaScript, launch actions, embedded files, XFA forms,
 *    encryption). Such files are stored in QUARANTINE: they cannot be opened until an admin
 *    reviewed and released them. This is NOT a virus scan (docs/PHASE_5B_ARCHITECTURE.md §21.4).
 * The file extension is never used for any decision.
 */
export const CV_MAX_BYTES = 5 * 1024 * 1024;

export type PdfCheck =
  | { ok: false; message: string }
  | { ok: true; bytes: Uint8Array; size: number; sha256: string; scan: "ungeprueft" | "verdaechtig" };

const ACTIVE = [/\/JavaScript\b/, /\/JS\b/, /\/Launch\b/, /\/EmbeddedFiles?\b/, /\/RichMedia\b/, /\/XFA\b/, /\/Encrypt\b/, /\/AA\b/, /\/SubmitForm\b/, /\/ImportData\b/];

export async function checkPdf(file: File): Promise<PdfCheck> {
  if (file.size <= 0) return { ok: false, message: "Die Datei ist leer." };
  if (file.size > CV_MAX_BYTES) return { ok: false, message: "Die Datei ist größer als 5 MB." };
  if (file.type !== "application/pdf") return { ok: false, message: "Bitte laden Sie Ihren Lebenslauf als PDF hoch." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size) return { ok: false, message: "Die Datei konnte nicht gelesen werden." };
  const head = Buffer.from(bytes.subarray(0, 5)).toString("latin1");
  if (head !== "%PDF-") return { ok: false, message: "Die Datei ist kein gültiges PDF." };
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString("latin1");
  if (!tail.includes("%%EOF")) return { ok: false, message: "Die Datei ist kein vollständiges PDF." };
  const text = Buffer.from(bytes).toString("latin1");
  const scan = ACTIVE.some((re) => re.test(text)) ? "verdaechtig" : "ungeprueft";
  return { ok: true, bytes, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), scan };
}

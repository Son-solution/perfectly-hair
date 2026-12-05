import "server-only";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { toCsv, toXlsx } from "@/features/payroll/export";
import type { Cell, ShapedReport } from "./report-shape";

/**
 * Report exports, generated on demand and never stored (exceljs, pdf-lib – both MIT).
 * CSV/XLSX reuse the payroll helpers, which neutralise spreadsheet formulas (= + - @ TAB CR).
 */
const pdfText = (s: string) => s.replace(/−/g, "-").replace(/[^\x20-\x7E -ÿ€–—„“”‚‘’…•]/g, "?");

export function reportCsv(r: ShapedReport, meta: string): string {
  const rows: Cell[][] = [[r.title], [meta], []];
  for (const t of r.tables) rows.push([t.heading], t.columns, ...t.rows, []);
  for (const n of r.notes) rows.push([n]);
  return toCsv(rows);
}

export async function reportXlsx(r: ShapedReport, meta: string): Promise<Buffer> {
  return toXlsx(r.tables.map((t, i) => ({
    name: `${i + 1} ${t.heading}`.replace(/[\\/?*[\]:]/g, " "),
    rows: [t.columns, ...t.rows, [], [meta], ...r.notes.map((n) => [n] as Cell[])],
    widths: t.columns.map((c, j) => (j === 0 ? 34 : Math.max(14, c.length + 2))),
  })));
}

/** A4 landscape tables with title, period and the notes (e.g. "estimated value ≠ revenue"). */
export async function reportPdf(r: ShapedReport, meta: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfText(r.title));
  pdf.setProducer("Perfectly Hair – Berichte");
  pdf.setCreationDate(new Date(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 40;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const text = (s: string, x: number, size: number, f = font, color = rgb(0, 0, 0), maxW?: number) => {
    let t = pdfText(s);
    if (maxW) while (t.length > 1 && f.widthOfTextAtSize(t, size) > maxW) t = t.slice(0, -2) + "…";
    page.drawText(t, { x, y, size, font: f, color });
  };
  text(r.title, M, 18, bold); y -= 22;
  text(meta, M, 9, font, rgb(0.35, 0.35, 0.35)); y -= 22;
  for (const t of r.tables) {
    if (y < M + 60) newPage();
    text(t.heading, M, 12, bold); y -= 18;
    const colW = (W - 2 * M) / t.columns.length;
    const header = () => { t.columns.forEach((c, i) => text(c, M + i * colW, 8, bold, rgb(0.3, 0.3, 0.3), colW - 6)); y -= 13; };
    header();
    if (t.rows.length === 0) { text("Keine Daten im Zeitraum.", M, 9, font, rgb(0.4, 0.4, 0.4)); y -= 14; }
    for (const row of t.rows) {
      if (y < M + 20) { newPage(); header(); }
      row.forEach((v, i) => text(v === null ? "–" : String(v), M + i * colW, 9, font, rgb(0, 0, 0), colW - 6));
      y -= 13;
    }
    y -= 12;
  }
  for (const n of r.notes) {
    for (const part of n.match(/.{1,150}(\s|$)/g) ?? [n]) { if (y < M) newPage(); text(part.trim(), M, 8, font, rgb(0.35, 0.35, 0.35)); y -= 11; }
  }
  return pdf.save();
}

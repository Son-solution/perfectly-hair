import "server-only";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/**
 * Export helpers (generated on demand, never stored). Libraries: exceljs (MIT), pdf-lib (MIT).
 * Spreadsheet formula injection: any text cell starting with = + - @ TAB or CR is prefixed with
 * an apostrophe (pure numbers like "-12,50" stay numbers). XLSX cells are written as typed
 * values; text is never interpreted as a formula.
 */
export type Cell = string | number | null;
const NUMERIC = /^-?\d+([.,]\d+)?$/;

export function safeText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && !NUMERIC.test(v) ? `'${v}` : v;
}

export function toCsv(rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "number" ? String(v) : safeText(v);
    return `"${s.replace(/"/g, '""')}"`;
  };
  return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
}

export async function toXlsx(sheets: { name: string; rows: Cell[][]; widths?: number[] }[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Perfectly Hair – Lohnvorbereitung";
  wb.created = new Date(0);   // no timestamp metadata needed
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31));
    for (const r of sh.rows) ws.addRow(r.map((v) => (typeof v === "string" ? safeText(v) : v)));
    ws.getRow(1).font = { bold: true };
    sh.widths?.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// WinAnsi (standard PDF fonts) cannot encode every character
const pdfText = (s: string) => s.replace(/−/g, "-").replace(/[^\x20-\x7E -ÿ€–—„“”‚‘’…•]/g, "?");

/** Simple A4 document: title, subtitle, key/value blocks and tables; always with the disclaimer. */
export async function toPdf(doc: { title: string; subtitle: string; blocks: { heading: string; rows: [string, string][] }[]; footer: string }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfText(doc.title));
  pdf.setProducer("Perfectly Hair – Lohnvorbereitung");
  pdf.setCreationDate(new Date(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([595.28, 841.89]);
  let y = 790;
  const line = (text: string, size = 10, f = font, x = 50, color = rgb(0, 0, 0)) => {
    if (y < 70) { page = pdf.addPage([595.28, 841.89]); y = 790; }
    page.drawText(pdfText(text), { x, y, size, font: f, color });
    y -= size + 6;
  };
  line(doc.title, 18, bold);
  line(doc.subtitle, 10, font, 50, rgb(0.35, 0.35, 0.35));
  y -= 4;
  line("ABRECHNUNGSVORBEREITUNG – KEINE LOHNABRECHNUNG. Vorläufige Werte zur Prüfung durch die Lohnbuchhaltung.", 9, bold);
  y -= 8;
  for (const b of doc.blocks) {
    y -= 4;
    line(b.heading, 12, bold);
    for (const [k, v] of b.rows) {
      if (y < 70) { page = pdf.addPage([595.28, 841.89]); y = 790; }
      page.drawText(pdfText(k), { x: 50, y, size: 10, font });
      const vt = pdfText(v);
      page.drawText(vt, { x: 545 - font.widthOfTextAtSize(vt, 10), y, size: 10, font });
      y -= 16;
    }
  }
  y -= 10;
  for (const part of doc.footer.match(/.{1,105}(\s|$)/g) ?? [doc.footer]) line(part.trim(), 8, font, 50, rgb(0.35, 0.35, 0.35));
  return pdf.save();
}

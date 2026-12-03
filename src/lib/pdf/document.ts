import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

import type { DocCell, DocumentSpec } from "@/lib/modules/panels";

/**
 * A `DocumentSpec` as a PDF. The screen and the print page draw the same description (components/modules/document-paper), so a
 * document downloaded or forwarded says what the school's own screen says: same rows, same order, same grades, same stamp.
 */

const INK = rgb(0.05, 0.14, 0.08);
const MUTED = rgb(0.37, 0.43, 0.4);
const RULE = rgb(0.84, 0.88, 0.86);
const SHADE = rgb(0.97, 0.98, 0.975);
const MARGIN = 34;

/** The built-in fonts cover Western European letters only. A letter they lack is written as its base letter rather than dropped. */
export function printable(text: string, supported: Set<number>): string {
  let out = "";
  for (const char of text.replaceAll("\n", " ")) {
    if (supported.has(char.codePointAt(0)!)) out += char;
    else if (char === "₦") out += "N";
    else {
      const base = [...char.normalize("NFD")].filter((part) => supported.has(part.codePointAt(0)!)).join("");
      out += base || "?";
    }
  }
  return out;
}

const textOf = (cell: DocCell) => (typeof cell === "string" ? cell : cell.text);
const boldOf = (cell: DocCell) => typeof cell !== "string" && Boolean(cell.bold);

export async function renderDocumentPdf(doc: DocumentSpec): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  const say = (text: string) => printable(text, supported);

  const widest = Math.max(0, ...(doc.tables ?? []).map((table) => table.heads.length));
  const size: [number, number] = widest > 8 ? [842, 595] : [595, 842];
  const width = size[0] - MARGIN * 2;
  let page: PDFPage = pdf.addPage(size);
  let y = size[1] - MARGIN;

  const room = (needed: number) => {
    if (y - needed >= MARGIN) return false;
    page = pdf.addPage(size);
    y = size[1] - MARGIN;
    return true;
  };
  const write = (text: string, x: number, at: number, options: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {}) =>
    page.drawText(say(text), { x, y: at, size: options.size ?? 9, font: options.font ?? regular, color: options.color ?? INK });
  const measure = (text: string, font: PDFFont, points: number) => font.widthOfTextAtSize(say(text), points);
  const wrap = (text: string, max: number, font: PDFFont, points: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (const word of say(text).split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, points) <= max) line = next;
      else {
        if (line) lines.push(line);
        line = word;
        while (font.widthOfTextAtSize(line, points) > max && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), points) > max) cut -= 1;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  };
  const rule = (at: number, color = RULE, thickness = 0.7) => page.drawLine({ start: { x: MARGIN, y: at }, end: { x: MARGIN + width, y: at }, thickness, color });

  const picture = async (source?: string): Promise<PDFImage | null> => {
    const match = source?.match(/^data:image\/(png|jpe?g);base64,(.+)$/);
    if (!match) return null;
    try {
      const bytes = Buffer.from(match[2]!, "base64");
      return match[1] === "png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    } catch {
      return null; // a file that is not really an image costs the picture, never the document
    }
  };
  const draw = (image: PDFImage, x: number, bottom: number, maxWidth: number, maxHeight: number) => {
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    page.drawImage(image, { x, y: bottom, width: image.width * scale, height: image.height * scale });
    return image.width * scale;
  };

  /* letterhead */
  const logo = await picture(doc.letterhead.logo);
  const left = MARGIN + (logo ? draw(logo, MARGIN, y - 40, 60, 40) + 10 : 0);
  write(doc.letterhead.name, left, y - 14, { font: bold, size: 15 });
  if (doc.letterhead.place) write(doc.letterhead.place, left, y - 27, { color: MUTED, size: 8.5 });
  if (doc.letterhead.contact) write(doc.letterhead.contact, left, y - 38, { color: MUTED, size: 8.5 });
  const right = (text: string, at: number, font: PDFFont, points: number, color = INK) => write(text, MARGIN + width - measure(text, font, points), at, { font, size: points, color });
  right(doc.kicker, y - 9, bold, 8, MUTED);
  right(doc.title, y - 22, bold, 11);
  if (doc.ref) right(doc.ref, y - 34, regular, 8, MUTED);
  if (doc.stamp) right(doc.stamp.text, y - 50, bold, 14, rgb(0.7, 0.23, 0.23));
  y -= doc.stamp ? 60 : 48;
  rule(y, INK, 1.4);

  /* who and what */
  const across = 4;
  for (let index = 0; index < doc.idents.length; index += across) {
    room(30);
    doc.idents.slice(index, index + across).forEach(([label, value], column) => {
      const x = MARGIN + (width / across) * column;
      write(label.toUpperCase(), x, y - 12, { font: bold, size: 7, color: MUTED });
      write(wrap(value, width / across - 8, bold, 9)[0]!, x, y - 23, { font: bold, size: 9 });
    });
    y -= 28;
  }
  y -= 4;

  /* tables */
  for (const table of doc.tables ?? []) {
    const points = table.heads.length > 12 ? 7.2 : 8.2;
    const pad = 4;
    const natural = table.heads.map((head, column) => Math.max(measure(head.label.toUpperCase(), bold, 6.6), ...table.rows.map((row) => measure(textOf(row[column] ?? ""), boldOf(row[column] ?? "") || column === 0 ? bold : regular, points))) + pad * 2);
    // Columns of words (names, remarks) give way first; columns of figures keep what they need.
    const flexible = table.heads.map((head) => (head.align ?? "left") === "left");
    const fixed = natural.reduce((sum, value, column) => sum + (flexible[column] ? 0 : value), 0);
    const wanted = natural.reduce((sum, value, column) => sum + (flexible[column] ? value : 0), 0);
    const share = wanted ? Math.max(0, width - fixed) / wanted : 0;
    let widths = natural.map((value, column) => (flexible[column] ? value * share : value));
    const total = widths.reduce((sum, value) => sum + value, 0);
    widths = widths.map((value) => (value * width) / total);

    const head = () => {
      const lines = table.heads.map((item, column) => wrap(item.label.toUpperCase(), widths[column]! - pad * 2, bold, 6.6));
      const height = Math.max(...lines.map((item) => item.length)) * 8 + 8;
      page.drawRectangle({ x: MARGIN, y: y - height, width, height, color: SHADE });
      let x = MARGIN;
      table.heads.forEach((item, column) => {
        lines[column]!.forEach((line, row) => {
          const offset = item.align === "center" ? (widths[column]! - measure(line, bold, 6.6)) / 2 : item.align === "right" ? widths[column]! - pad - measure(line, bold, 6.6) : pad;
          write(line, x + offset, y - 10 - row * 8, { font: bold, size: 6.6, color: MUTED });
        });
        x += widths[column]!;
      });
      y -= height;
      rule(y);
    };

    room(40);
    head();
    for (const row of table.rows) {
      const lines = table.heads.map((_, column) => wrap(textOf(row[column] ?? ""), widths[column]! - pad * 2, boldOf(row[column] ?? "") || column === 0 ? bold : regular, points));
      const height = Math.max(...lines.map((item) => item.length)) * (points + 2.4) + 7;
      if (room(height)) head();
      let x = MARGIN;
      table.heads.forEach((item, column) => {
        const font = boldOf(row[column] ?? "") || column === 0 ? bold : regular;
        lines[column]!.forEach((line, index) => {
          const offset = item.align === "center" ? (widths[column]! - measure(line, font, points)) / 2 : item.align === "right" ? widths[column]! - pad - measure(line, font, points) : pad;
          write(line, x + offset, y - points - 3 - index * (points + 2.4), { font, size: points });
        });
        x += widths[column]!;
      });
      y -= height;
      rule(y);
    }
    y -= 12;
  }

  /* totals */
  if (doc.totals?.length) {
    room(46);
    const box = width / doc.totals.length;
    doc.totals.forEach((item, index) => {
      const x = MARGIN + box * index;
      page.drawRectangle({ x: x + 2, y: y - 42, width: box - 4, height: 42, borderColor: RULE, borderWidth: 0.7 });
      write(item.label.toUpperCase(), x + 7, y - 11, { font: bold, size: 6.6, color: MUTED });
      write(item.value, x + 7, y - 26, { font: bold, size: 12 });
      if (item.sub) write(wrap(item.sub, box - 14, regular, 7)[0]!, x + 7, y - 37, { size: 7, color: MUTED });
    });
    y -= 54;
  }

  /* ratings and the grading key, two to a line */
  const groups = doc.groups ?? [];
  for (let index = 0; index < groups.length; index += 2) {
    const pair = groups.slice(index, index + 2);
    const height = Math.max(...pair.map((group) => group.items.length)) * 11 + 18;
    room(height);
    pair.forEach((group, column) => {
      const x = MARGIN + (width / 2) * column;
      write(group.title.toUpperCase(), x, y - 10, { font: bold, size: 7, color: MUTED });
      group.items.forEach(([label, value], line) => {
        const at = y - 22 - line * 11;
        write(label, x, at, { size: 8 });
        write(value, x + width / 2 - 14 - measure(value, bold, 8), at, { font: bold, size: 8 });
      });
    });
    y -= height + 6;
  }

  /* remarks */
  for (const block of doc.blocks ?? []) {
    const lines = wrap(block.body, width - 4, regular, 9);
    room(lines.length * 12 + 30);
    write(block.label.toUpperCase(), MARGIN, y - 10, { font: bold, size: 7, color: MUTED });
    lines.forEach((line, index) => write(line, MARGIN, y - 23 - index * 12));
    y -= lines.length * 12 + 16;
    if (block.by) {
      write(block.by, MARGIN, y - 4, { size: 7.5, color: MUTED });
      y -= 10;
    }
    y -= 6;
  }

  /* signature and stamp */
  if (doc.signatures?.length) {
    room(62);
    const box = width / doc.signatures.length;
    for (let index = 0; index < doc.signatures.length; index += 1) {
      const line = doc.signatures[index]!;
      const x = MARGIN + box * index;
      const image = await picture(line.image);
      if (image) draw(image, x, y - 40, box - 30, 36);
      page.drawLine({ start: { x, y: y - 42 }, end: { x: x + box - 24, y: y - 42 }, thickness: 0.7, color: MUTED });
      write(line.label, x, y - 53, { size: 7.5, color: MUTED });
    }
    y -= 62;
  }

  /* foot */
  const note = doc.footNote ? wrap(doc.footNote, width * 0.66, regular, 7.5) : [];
  const ref = doc.footRef?.split("\n") ?? [];
  if (note.length || ref.length) {
    room(Math.max(note.length, ref.length) * 10 + 14);
    rule(y - 4);
    note.forEach((line, index) => write(line, MARGIN, y - 16 - index * 10, { size: 7.5, color: MUTED }));
    ref.forEach((line, index) => right(line, y - 16 - index * 10, regular, 7.5, MUTED));
  }

  return pdf.save();
}

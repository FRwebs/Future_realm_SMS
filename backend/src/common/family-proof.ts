import { BadRequestException } from "@nestjs/common";

/**
 * The paper a family attaches to what they send in, and the one thing that must happen to it first.
 *
 * A parent photographing a bank slip on a phone is handing the school a file that, left alone, says
 * where the photograph was taken. The school asked for proof of a payment, not for the family's
 * address, so the location is stripped out of the bytes before anything is stored — once, here,
 * rather than in each of the forms that accept one.
 */

/** What a family may attach: a scan or a photograph of the paper. */
export const PROOF_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;

/** 1.5 MB, said in the base64 characters a data URL of that size takes. */
export const MAX_PROOF_CHARS = 2_200_000;

export const PROOF_REFUSED = "Attach a PDF, or a PNG, JPEG or WebP photo, under 1.5 MB.";

export type ProofFile = { name: string; data: string };

type Stored = { name: string; mimeType: string; sizeBytes: number; dataUrl: string };

/**
 * JPEG: drop every APP1 and APP2 segment.
 *
 * GPS coordinates travel in EXIF, which a phone writes into APP1 ("Exif\0\0"); XMP and the Flashpix
 * extension ride in APP1 and APP2 beside it and carry the same kind of thing. Nothing a reader needs
 * to draw the picture lives in either, so both come out whole and the scan data behind them is left
 * exactly as it was.
 */
function jpegWithoutLocation(bytes: Buffer): Buffer {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep: Buffer[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1]!;
    // Start of scan: the compressed image runs to the end of the file, so it is copied as it stands.
    if (marker === 0xda) { keep.push(bytes.subarray(at)); at = bytes.length; break; }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { keep.push(bytes.subarray(at, at + 2)); at += 2; continue; }
    const size = bytes.readUInt16BE(at + 2);
    if (size < 2 || at + 2 + size > bytes.length) break;
    const drop = marker === 0xe1 || marker === 0xe2;
    if (!drop) keep.push(bytes.subarray(at, at + 2 + size));
    at += 2 + size;
  }
  if (at < bytes.length) keep.push(bytes.subarray(at));
  return Buffer.concat(keep);
}

/** PNG: drop the eXIf chunk, which is the only place a PNG keeps a camera's coordinates. */
function pngWithoutLocation(bytes: Buffer): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(signature)) return bytes;
  const keep: Buffer[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(at);
    const end = at + 12 + size;
    if (size > bytes.length || end > bytes.length) break;
    const type = bytes.subarray(at + 4, at + 8).toString("latin1");
    if (type !== "eXIf") keep.push(bytes.subarray(at, end));
    at = end;
    if (type === "IEND") break;
  }
  if (at < bytes.length) keep.push(bytes.subarray(at));
  return Buffer.concat(keep);
}

/** WebP: drop the EXIF and XMP chunks of a RIFF container, and correct the container's own length. */
function webpWithoutLocation(bytes: Buffer): Buffer {
  if (bytes.length < 12 || bytes.subarray(0, 4).toString("latin1") !== "RIFF" || bytes.subarray(8, 12).toString("latin1") !== "WEBP") return bytes;
  const keep: Buffer[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(at + 4);
    const end = at + 8 + size + (size % 2);
    if (size > bytes.length || end > bytes.length) break;
    const type = bytes.subarray(at, at + 4).toString("latin1");
    if (type !== "EXIF" && type !== "XMP ") keep.push(bytes.subarray(at, end));
    at = end;
  }
  if (!keep.length) return bytes;
  const body = Buffer.concat(keep);
  const head = Buffer.from(bytes.subarray(0, 12));
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}

/**
 * Reads what the browser sent, refuses what the school does not take, and hands back the file with
 * its location stripped. A PDF goes through as it is: a scanner writes no coordinates into one.
 */
export function proofWithoutLocation(file: ProofFile, fallbackName: string): Stored {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(file.data);
  if (!match || !(PROOF_TYPES as readonly string[]).includes(match[1]!)) throw new BadRequestException(PROOF_REFUSED);
  const mimeType = match[1]!;
  const raw = Buffer.from(match[2]!, "base64");
  const clean =
    mimeType === "image/jpeg" ? jpegWithoutLocation(raw)
    : mimeType === "image/png" ? pngWithoutLocation(raw)
    : mimeType === "image/webp" ? webpWithoutLocation(raw)
    : raw;
  return { name: file.name?.trim() || fallbackName, mimeType, sizeBytes: clean.length, dataUrl: `data:${mimeType};base64,${clean.toString("base64")}` };
}

/** What the family attached, handed to a reader who is allowed it. `bytes` is the file itself. */
export function proofBytes(row: { dataUrl: string; mimeType: string; name: string }) {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(row.dataUrl);
  if (!match) return null;
  return { mime: row.mimeType || match[1]!, bytes: Buffer.from(match[2]!, "base64"), name: row.name };
}

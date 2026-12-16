import { describe, expect, it } from "vitest";

import { PROOF_REFUSED, proofBytes, proofWithoutLocation } from "../../backend/src/common/family-proof";

/**
 * PA-008: a family may now photograph the bank slip or the hospital card. The photograph a phone
 * takes says where it was taken, and the school asked for proof of a payment, not for the family's
 * address — so what these pin down is that the location comes out and the picture survives.
 */

const dataUrl = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString("base64")}`;

/** A JPEG with an APP1 EXIF block holding a GPS tag, an APP0 block, and a scan. */
function jpegWithExif(): Buffer {
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from("GPSLatitude 6.5244 N", "latin1")]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), lengthOf(exif), exif]);
  const jfif = Buffer.from("JFIF\0", "latin1");
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0]), lengthOf(jfif), jfif]);
  const scan = Buffer.concat([Buffer.from([0xff, 0xda, 0x00, 0x03, 0x01]), Buffer.from("picture", "latin1"), Buffer.from([0xff, 0xd9])]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, app1, scan]);
}

function lengthOf(body: Buffer): Buffer {
  const size = Buffer.alloc(2);
  size.writeUInt16BE(body.length + 2);
  return size;
}

/** A PNG with an eXIf chunk between the header and the end. */
function pngWithExif(): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, body: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    return Buffer.concat([size, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  return Buffer.concat([signature, chunk("IHDR", Buffer.alloc(13)), chunk("eXIf", Buffer.from("GPSLatitude 6.5244 N", "latin1")), chunk("IDAT", Buffer.from("pixels", "latin1")), chunk("IEND", Buffer.alloc(0))]);
}

describe("the paper a family attaches", () => {
  it("strips a JPEG's EXIF, and keeps the picture", () => {
    const kept = proofWithoutLocation({ name: "slip.jpg", data: dataUrl("image/jpeg", jpegWithExif()) }, "Fee query proof");
    const bytes = proofBytes({ ...kept })!.bytes;
    expect(bytes.includes(Buffer.from("GPSLatitude", "latin1"))).toBe(false);
    expect(bytes.includes(Buffer.from("picture", "latin1"))).toBe(true);
    // Still a JPEG: the markers either side of what was dropped are untouched.
    expect(bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))).toBe(true);
    expect(bytes.includes(Buffer.from("JFIF", "latin1"))).toBe(true);
  });

  it("strips a PNG's eXIf chunk, and keeps the pixels", () => {
    const kept = proofWithoutLocation({ name: "card.png", data: dataUrl("image/png", pngWithExif()) }, "Absence explanation proof");
    const bytes = proofBytes({ ...kept })!.bytes;
    expect(bytes.includes(Buffer.from("GPSLatitude", "latin1"))).toBe(false);
    expect(bytes.includes(Buffer.from("pixels", "latin1"))).toBe(true);
    expect(bytes.includes(Buffer.from("IEND", "latin1"))).toBe(true);
  });

  it("passes a PDF through whole — a scanner writes no coordinates", () => {
    const pdf = Buffer.from("%PDF-1.4 hospital letter", "latin1");
    const kept = proofWithoutLocation({ name: "letter.pdf", data: dataUrl("application/pdf", pdf) }, "proof");
    expect(proofBytes({ ...kept })!.bytes.equals(pdf)).toBe(true);
    expect(kept.sizeBytes).toBe(pdf.length);
  });

  it("refuses anything the school does not take, and says what it does", () => {
    expect(() => proofWithoutLocation({ name: "sheet.xlsx", data: dataUrl("application/vnd.ms-excel", Buffer.from("x")) }, "proof")).toThrow(PROOF_REFUSED);
    expect(() => proofWithoutLocation({ name: "nothing", data: "not-a-data-url" }, "proof")).toThrow(PROOF_REFUSED);
  });

  it("falls back to a name when the browser sent none", () => {
    const kept = proofWithoutLocation({ name: "  ", data: dataUrl("image/png", pngWithExif()) }, "Fee query proof");
    expect(kept.name).toBe("Fee query proof");
  });
});

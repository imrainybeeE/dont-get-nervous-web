import { inflateSync } from "fflate";
import { ImportError } from "./ScriptImporter.ts";
import { parseXML, type XMLDelegate } from "./XMLReader.ts";

const invalidWordFile = (): ImportError =>
  ImportError.unreadable("This Word file couldn't be read. Open it in Word and save a new .docx copy.");

/** Reads one file from a ZIP archive such as a .docx. Field offsets follow PKWARE's APPNOTE.TXT, section 4.3. */
class ZipArchive {
  readonly data: Uint8Array;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  file(wanted: string): Uint8Array {
    const wantedName = new TextEncoder().encode(wanted);
    const [entryCount, directoryStart] = this.endOfDirectory();
    let entry = directoryStart;
    for (let index = 0; index < entryCount; index++) {
      if (this.number(entry, 4) !== 0x02014b50) throw invalidWordFile();
      const flags = this.number(entry + 8, 2);
      const method = this.number(entry + 10, 2);
      const checksum = this.number(entry + 16, 4);
      const packedSize = this.number(entry + 20, 4);
      const size = this.number(entry + 24, 4);
      const nameLength = this.number(entry + 28, 2);
      const extraLength = this.number(entry + 30, 2);
      const commentLength = this.number(entry + 32, 2);
      const disk = this.number(entry + 34, 2);
      const localHeader = this.number(entry + 42, 4);
      const name = this.bytes(entry + 46, nameLength);
      if (bytesEqual(name, wantedName)) {
        const isEncrypted = (flags & 1) === 1;
        if (isEncrypted || disk !== 0) throw invalidWordFile();
        const [packed, packedEnd] = this.packedData(localHeader, name, method, packedSize);
        if (packedEnd > directoryStart) throw invalidWordFile();
        const file = unpack(packed, method, size);
        if (crc32(file) !== checksum) throw invalidWordFile();
        return file;
      }
      entry += 46 + nameLength + extraLength + commentLength;
    }
    throw invalidWordFile();
  }

  /** Finds the end-of-central-directory record, which sits at the very end after an optional comment. */
  private endOfDirectory(): [entryCount: number, directoryStart: number] {
    // The comment can be up to 65,535 bytes long and may itself contain the record's signature.
    const count = this.data.length;
    for (let end = count - 22; end >= Math.max(0, count - 22 - 65_535); end--) {
      if (this.number(end, 4) !== 0x06054b50 || this.number(end + 20, 2) !== count - end - 22) continue;
      const diskNumbers = this.number(end + 4, 4);
      const entriesOnDisk = this.number(end + 8, 2);
      const entryCount = this.number(end + 10, 2);
      const directorySize = this.number(end + 12, 4);
      const directoryStart = this.number(end + 16, 4);
      if (diskNumbers !== 0 || entriesOnDisk !== entryCount || directoryStart + directorySize !== end) continue;
      return [entryCount, directoryStart];
    }
    throw invalidWordFile();
  }

  /** The local header repeats the name and method; its sizes may be zero, so the directory's sizes are used. Returns
   *  the packed bytes and the offset just past them. */
  private packedData(localHeader: number, name: Uint8Array, method: number, packedSize: number): [Uint8Array, number] {
    if (this.number(localHeader, 4) !== 0x04034b50 || (this.number(localHeader + 6, 2) & 1) !== 0
      || this.number(localHeader + 8, 2) !== method) throw invalidWordFile();
    const nameLength = this.number(localHeader + 26, 2);
    const extraLength = this.number(localHeader + 28, 2);
    if (!bytesEqual(this.bytes(localHeader + 30, nameLength), name)) throw invalidWordFile();
    const start = localHeader + 30 + nameLength + extraLength;
    return [this.bytes(start, packedSize), start + packedSize];
  }

  private bytes(offset: number, count: number): Uint8Array {
    if (offset < 0 || count < 0 || offset > this.data.length - count) throw invalidWordFile();
    return this.data.subarray(offset, offset + count);
  }

  /** ZIP numbers are little-endian. */
  private number(offset: number, size: number): number {
    return this.bytes(offset, size).reduceRight((value, byte) => value * 256 + byte, 0);
  }
}

/** Method 0 is stored as is; method 8 is raw DEFLATE. */
function unpack(packed: Uint8Array, method: number, size: number): Uint8Array {
  if (size <= 0 || size > 32 * 1024 * 1024 || packed.length === 0) throw invalidWordFile();
  if (method === 0 && size === packed.length) return packed.slice();
  if (method !== 8) throw invalidWordFile();
  // One spare byte tells an exact fit apart from output cut off at the advertised size. Inflating into a fixed
  // buffer keeps a ZIP bomb from taking more memory than that.
  let output: Uint8Array;
  try {
    output = inflateSync(packed, { out: new Uint8Array(size + 1) });
  } catch {
    throw invalidWordFile();
  }
  if (output.length !== size) throw invalidWordFile();
  return output;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

/** zlib's crc32. */
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** XML's encoding rules: a byte-order mark or the opening tag's byte pattern picks UTF-16. */
function decodeXML(data: Uint8Array): string {
  const big = (data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0 && data[1] === 0x3c);
  const little = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0x3c && data[1] === 0);
  const encoding = big ? "utf-16be" : little ? "utf-16le" : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(data);
  const declared = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/iu.exec(text)?.[1]?.toLowerCase();
  if (declared !== undefined && declared !== encoding && !(declared === "utf-16" && (big || little))) throw invalidWordFile();
  return text;
}

export class WordDocumentReader implements XMLDelegate {
  private paragraphs: string[] = [];
  private paragraph = "";
  private isHeading = false;
  private inText = false;
  private inRun = false;

  static text(data: Uint8Array): string {
    const xml = new ZipArchive(data).file("word/document.xml");
    const reader = new WordDocumentReader();
    try {
      parseXML(decodeXML(xml), reader);
    } catch {
      throw invalidWordFile();
    }
    return reader.paragraphs.join("\n\n");
  }

  private isWord(namespace: string | undefined): boolean {
    return namespace === "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      || namespace === "http://purl.oclc.org/ooxml/wordprocessingml/main";
  }

  didStartElement(name: string, namespaceURI: string | undefined, attributes: [string, string][]): void {
    if (!this.isWord(namespaceURI)) return;
    switch (name) {
      case "p":
        this.paragraph = "";
        this.isHeading = false;
        break;
      case "r":
        this.inRun = true;
        break;
      case "t":
        this.inText = true;
        break;
      case "tab":
        if (this.inRun) this.paragraph += "\t";
        break;
      case "br":
      case "cr":
        if (this.inRun) this.paragraph += "\n";
        break;
      case "pStyle": {
        const style = attributes.find(([key]) => key.split(":").at(-1) === "val")?.[1] ?? "";
        this.isHeading = style.startsWith("Heading") || style.startsWith("Title");
        break;
      }
    }
  }

  foundCharacters(text: string): void {
    if (this.inText) this.paragraph += text;
  }

  didEndElement(name: string, namespaceURI: string | undefined): void {
    if (!this.isWord(namespaceURI)) return;
    if (name === "t") this.inText = false;
    if (name === "r") this.inRun = false;
    if (name === "p") this.paragraphs.push((this.isHeading && this.paragraph !== "" ? "# " : "") + this.paragraph);
  }
}

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ImportError, ScriptImporter, type ImportFile } from "../../src/ScriptImport/index.ts";

const fixture = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
const file = (name: string, data: Uint8Array | string, type?: string): ImportFile =>
  ({ name, type, data: typeof data === "string" ? new TextEncoder().encode(data) : data });

async function importError(source: File | ImportFile): Promise<ImportError> {
  try {
    await ScriptImporter.fromFile(source);
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }
  throw new Error("The import succeeded.");
}

describe("File", () => {
  // These fixtures are exports of "# My speech\n\nOur class planted a tree."; the fixtures are its
  // output. A browser cannot pick the .rtfd package textutil also makes.
  test("textutil documents", async () => {
    for (const format of ["docx", "rtf", "html"]) {
      const draft = await ScriptImporter.fromFile(file(`export.${format}`, fixture(`export.${format}`)));
      expect(draft.title, `${format}: ${draft.body}`).toBe("My speech");
      expect(draft.body, `${format}: ${draft.body}`).toBe("# My speech\n\nOur class planted a tree.");
    }
  });

  test("styled Word", async () => {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>My speech</w:t></w:r></w:p>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>
<w:r><w:t>One</w:t><w:tab/><w:t>tree.</w:t><w:br/><w:t>Many birds.</w:t></w:r></w:p>
<w:p/><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">Part </w:t></w:r><w:r><w:t>two</w:t></w:r></w:p>
<w:p><w:r><w:t>Leaves &amp; branches.</w:t></w:r><w:r><w:delText>deleted words</w:delText></w:r></w:p>
</w:body></w:document>`;
    const archive = storedZIP("word/document.xml", xml);
    const draft = await ScriptImporter.fromFile(file("styled.docx", archive));
    expect(draft.title).toBe("My speech");
    expect(draft.body).toBe("# My speech\n\nOne\ttree.\nMany birds.\n\n# Part two\n\nLeaves & branches.");
    for (const bad of [archive.subarray(0, archive.length - 1), new TextEncoder().encode("not a Word document")]) {
      expect(await importError(file("styled.docx", bad))).toBeInstanceOf(ImportError);
    }
  });

  test("encodings and errors", async () => {
    const text = "We'll meet at the café.";
    const utf16 = new Uint8Array([0xff, 0xfe, ...[...text].flatMap((character) => {
      const code = character.charCodeAt(0);
      return [code & 0xff, code >> 8];
    })]);
    for (const data of [new TextEncoder().encode(text), utf16, new Uint8Array([...text].map((character) => character.charCodeAt(0)))]) {
      const draft = await ScriptImporter.fromFile(file("cafe.md", data));
      expect([draft.body, draft.title]).toEqual([text, "cafe"]);
    }
    for (const [ext, message] of [
      ["pages", "Pages files can't be opened directly. In Pages, choose File > Export To > Word, then import that."],
      ["xyz", "This kind of file can't be opened. Try a text, Word, RTF, web page or PDF file instead."],
    ] as const) {
      expect((await importError(file(`test.${ext}`, ""))).reason).toEqual({ kind: "unsupported", message });
    }
    expect((await importError(file("blank.txt", ""))).reason).toEqual({ kind: "empty" });
  });

  test("PDF pages", async () => {
    const draft = await ScriptImporter.fromFile(file("Recital.pdf", fixture("Recital.pdf")));
    expect(draft.body).toBe("Good morning, everyone.\nToday I will tell you about our garden.\n\nIt started last year.\n\nThank you.");
    expect(draft.title).toBe("Recital");
  });

  test("rich text from other apps", async () => {
    const fromRTF = await ScriptImporter.fromFile(file("Speech.rtf",
      String.raw`{\rtf1\ansi{\fonttbl\f0 Helvetica;}\f0\fs24 Good morning,\line Dear friends.\par We planted a tree.\par}`));
    expect(fromRTF.body).toBe("Good morning,\nDear friends.\n\nWe planted a tree.");
    expect(fromRTF.title).toBe("Speech");

    const fromHTML = await ScriptImporter.fromFile(file("page.html",
      "<h1>Our garden</h1><p>Good morning,<br>Dear friends.</p><p>We planted a tree.</p><ul><li>one</li><li>two</li></ul>"));
    expect(fromHTML.body).toBe("Good morning,\nDear friends.\n\nWe planted a tree.\n\none\n\ntwo");
    expect(fromHTML.title).toBe("Our garden");
  });
  test.each([
    ["font charset", String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fnil\fcharset134 SimSun;}}\f0 \'c4\'e3\'ba\'c3.}`, "你好."],
    ["Macintosh", String.raw`{\rtf1\mac caf\'8e.}`, "café."],
    ["nested code page", String.raw`{\rtf1\ansi\ansicpg1252 A{\ansicpg1251 \'cf\'f0} \'e9.}`, "AПр é."],
    ["explicit font code page", String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0\fnil Arial;}{\f1\fnil\fcharset0\cpg936 SimSun;}}\f1 \'c4\'e3\'ba\'c3\f0  caf\'e9.}`, "你好 café."],
  ])("RTF preserves %s encoding", async (_name, source, expected) => {
    expect((await ScriptImporter.fromFile(file("speech.rtf", source))).body).toBe(expected);
  });

  // Browser files, and a name without an extension.
  test("a browser File, and the MIME type when the name has no extension", async () => {
    const picked = new File([fixture("export.docx")], "export.docx");
    expect((await ScriptImporter.fromFile(picked)).body).toBe("# My speech\n\nOur class planted a tree.");
    const untyped = file("Recital", fixture("Recital.pdf"), "application/pdf");
    expect((await ScriptImporter.fromFile(untyped)).title).toBe("Recital");
    expect((await importError(file("notes", "Hello."))).reason.kind).toBe("unsupported");
  });

  test("pdf.js is loaded only for a PDF", async () => {
    let loads = 0;
    const options = {
      loadPDF: async () => {
        loads++;
        return import("pdfjs-dist/legacy/build/pdf.mjs");
      },
    };
    await ScriptImporter.fromFile(file("speech.txt", "We begin."), options);
    await ScriptImporter.fromFile(file("export.docx", fixture("export.docx")), options);
    expect(loads).toBe(0);
    await ScriptImporter.fromFile(file("Recital.pdf", fixture("Recital.pdf")), options);
    expect(loads).toBe(1);
    expect((await importError(file("broken.pdf", "not a PDF"))).reason)
      .toEqual({ kind: "unreadable", message: "This PDF couldn't be opened. Check that it opens on this device, then try again." });
  });
});

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZIP(name: string, contents: string | Uint8Array): Uint8Array {
  const data = typeof contents === "string" ? new TextEncoder().encode(contents) : contents;
  const path = new TextEncoder().encode(name);
  const fields = (values: [number, number][]): number[] =>
    values.flatMap(([value, width]) => Array.from({ length: width }, (_, index) => Math.floor(value / 256 ** index) & 0xff));
  const shared = fields([[20, 2], [0, 2], [0, 2], [0, 4], [crc32(data), 4], [data.length, 4], [data.length, 4], [path.length, 2], [0, 2]]);
  const local = [...fields([[0x04034b50, 4]]), ...shared, ...path, ...data];
  const directory = [...fields([[0x02014b50, 4], [20, 2]]), ...shared, ...fields([[0, 2], [0, 2], [0, 2], [0, 4], [0, 4]]), ...path];
  return new Uint8Array([...local, ...directory,
    ...fields([[0x06054b50, 4], [0, 4], [1, 2], [1, 2], [directory.length, 4], [local.length, 4], [0, 2]])]);
}

const wordXML = (text: string): string =>
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
  text + '</w:t></w:r></w:p></w:body></w:document>';
const wordFile = (text: string): ImportFile => file("audit.docx", storedZIP("word/document.xml", wordXML(text)));
const pdfFile = (name: string, runs: [string, number, number][], rotation = 0): ImportFile => {
  const stream = runs.map(([text, x, y]) => "BT /F1 20 Tf 1 0 0 1 " + x + " " + y + " Tm (" + text + ") Tj ET\n").join("");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate " + rotation +
      " /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  const xref = pdf.length;
  pdf += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n" +
    offsets.slice(1).map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return file(name + ".pdf", pdf);
};

describe("ScriptImport audit", () => {
  test("3 PDF visual reading order", async () => {
    const draft = await ScriptImporter.fromFile(pdfFile("outOfOrder", [
      ["Third sentence.", 50, 400], ["First sentence.", 50, 700], ["Second sentence.", 50, 670],
    ]));
    expect(draft).toEqual({ title: "outOfOrder", body: "First sentence.\nSecond sentence.\n\nThird sentence.", language: "en", warnings: [] });
  });
  test("3 PDF paragraph gap at 20pt", async () => {
    const draft = await ScriptImporter.fromFile(pdfFile("largeGap", [
      ["First sentence.", 50, 700], ["Second sentence.", 50, 660], ["Third sentence.", 50, 610],
    ]));
    expect(draft.body).toBe("First sentence.\nSecond sentence.\nThird sentence.");
  });
  test("3 PDF columns and rotated page", async () => {
    const columns = await ScriptImporter.fromFile(pdfFile("columns", [
      ["Left one.", 50, 700], ["Right one.", 300, 700], ["Left two.", 50, 670], ["Right two.", 300, 670],
    ]));
    expect(columns.body).toBe("Left one. Right one.\nLeft two. Right two.");
    const rotated = await ScriptImporter.fromFile(pdfFile("rotated", [
      ["First sentence.", 50, 700], ["Second sentence.", 50, 670], ["Third sentence.", 50, 400],
    ], 90));
    expect(rotated.body).toBe("First sentence.\nSecond sentence.\n\nThird sentence.");
  });
  test("4 Word CDATA", async () => {
    expect((await ScriptImporter.fromFile(wordFile("A <![CDATA[Hello]]> B."))).body).toBe("A Hello B.");
  });
  test.each([
    ["display none", '<p>Visible.</p><p style="display:none">Secret.</p><p>End.</p>', "Visible.\n\nEnd."],
    ["raw script", '<script>var s="</script-not>"; </style>Hidden text.</script><p>Visible.</p>', "Visible."],
  ])("5 HTML hides %s", async (_name, input, expected) => {
    expect(await ScriptImporter.fromFile(file("audit.html", input))).toEqual({
      title: "audit", body: expected, language: undefined, warnings: [],
    });
  });
  test("6 XML inherited entity is unreadable", async () => {
    expect((await importError(wordFile("A &constructor; B."))).reason.kind).toBe("unreadable");
  });
  test("6 RTF inherited control word is ignored", async () => {
    expect((await ScriptImporter.fromFile(file("audit.rtf", "{\\rtf1\\ansi Hello. \\constructor World.}"))).body).toBe("Hello. World.");
  });
  test.each([["invalid name", "A <1bad/> B."], ["literal NUL", "A\u0000 B."]])("7 Word rejects %s", async (_name, input) => {
    expect((await importError(wordFile(input))).reason.kind).toBe("unreadable");
  });
  test("8 Word BOM-less UTF-16", async () => {
    const xml = '<?xml version="1.0" encoding="UTF-16"?>' + wordXML("Hello.");
    for (const little of [true, false]) {
      const bytes = new Uint8Array(xml.length * 2);
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < xml.length; i++) view.setUint16(i * 2, xml.charCodeAt(i), little);
      expect((await ScriptImporter.fromFile(file("audit.docx", storedZIP("word/document.xml", bytes)))).body).toBe("Hello.");
    }
  });
  test.each([
    "Seluruh masyarakat menyambut perayaan kemerdekaan negara.",
    "Perpaduan membawa kemajuan, kesejahteraan, kebahagiaan.",
  ])("9 Malay speech: %s", (input) => {
    expect(ScriptImporter.fromText(input).language).toBe("ms");
  });
  test("9 Malay passive prefix and existing language probes", () => {
    expect(ScriptImporter.fromText("Ditulis, dibaca, disalin, disimpan.").language).toBe("ms");
    expect(ScriptImporter.fromText("Digital discussions divide opinions.").language).toBe("en");
    expect(ScriptImporter.fromText("我们今天一起学习中文。 We are learning together today.").language).toBe("en");
    expect(ScriptImporter.fromText("123456789012345678901234567890").language).toBeUndefined();
    expect(ScriptImporter.fromText("Bonjour tout le monde, bienvenue à notre école.").language).toBe("en");
    expect(ScriptImporter.fromText("Selamat pagi!").language).toBeUndefined();
  });
  test("11 RTF unclosed root is unreadable", async () => {
    expect((await importError(file("audit.rtf", "{\\rtf1\\ansi Hello."))).reason.kind).toBe("unreadable");
  });
  test.each([
    ["trailing text", "{\\rtf1\\ansi Hello.} Extra.", "Hello."],
    ["oversized binary", "{\\rtf1\\ansi Hello.\\bin999999999999999999999999 World.}", "Hello.World."],
    ["oversized Unicode", "{\\rtf1\\ansi A\\u9999999999999999999999? B.}", "A? B."],
  ])("11 RTF %s", async (_name, input, expected) => {
    expect((await ScriptImporter.fromFile(file("audit.rtf", input))).body).toBe(expected);
  });
  test.each([
    ["alpha", "&alpha;", "α"], ["arrow", "&rarr;", "→"], ["C1", "&#128;", "€"], ["legacy prefix", "&ampx.", "&x."],
    ["combined", "<p>Math: &alpha; &rarr; &#128; &bogus; &ampx.</p>", "Math: α → € &bogus; &x."],
    ["list overflow", '<ol start="' + "9".repeat(400) + '"><li>One.</li></ol>', "1\tOne."],
  ])("11 HTML %s", async (_name, input, expected) => {
    expect((await ScriptImporter.fromFile(file("audit.html", input))).body).toBe(expected);
  });
  test("12 PDF loading rejection destroys task", async () => {
    let destroyed = 0;
    const loadPDF = async () => ({
      VerbosityLevel: { ERRORS: 0 },
      getDocument: () => ({
        promise: Promise.reject(Object.assign(new Error("Password"), { name: "PasswordException" })),
        destroy: async () => { destroyed++; },
      }),
    }) as unknown as typeof import("pdfjs-dist/legacy/build/pdf.mjs");
    await expect(ScriptImporter.fromFile(file("locked.pdf", ""), { loadPDF })).rejects.toMatchObject({
      reason: { kind: "unreadable", message: "This PDF is password-protected. Remove the password, then import it again." },
    });
    expect(destroyed).toBe(1);
  });
  test("A ZIP rejects encryption in either header", async () => {
    const original = storedZIP("word/document.xml", wordXML("Hello."));
    const directory = new DataView(original.buffer, original.byteOffset, original.byteLength).getUint32(original.length - 6, true);
    for (const offset of [6, directory + 8]) {
      const bytes = original.slice();
      bytes[offset] = 1;
      expect((await importError(file("audit.docx", bytes))).reason.kind).toBe("unreadable");
    }
  });
  test("B Word declared DTD entities remain unreadable", async () => {
    const xml = '<!DOCTYPE w:document [<!ENTITY greet "Hello">]>' + wordXML("&greet; world.");
    expect((await importError(file("audit.docx", storedZIP("word/document.xml", xml)))).reason.kind).toBe("unreadable");
  });
});

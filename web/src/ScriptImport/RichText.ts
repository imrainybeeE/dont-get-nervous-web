// RTF and HTML import, which FileImport uses only for its text. Both readers give the same plain text for the same
// document: paragraphs end with "\n", a line break inside one is U+2028, list items start with "\t•\t" or "\t1\t",
// and an image is U+FFFC. Neither loads anything.
// RTF

import { htmlEntities } from "./HTMLEntities.ts";

// RTF

/** Destinations whose text is not part of the document. Unknown ones marked `\*` are skipped too. */
const skippedDestinations = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "header", "headerl", "headerr", "headerf", "footer", "footerl",
  "footerr", "footerf", "listtable", "listoverridetable", "revtbl", "rsidtbl", "filetbl", "generator", "xmlnstbl",
  "themedata", "colorschememapping", "latentstyles", "datastore", "fldinst", "object", "nonshppict", "pgdsctbl",
  "footnote", "annotation", "expandedcolortbl", "mmathPr", "operator", "author", "title", "subject", "keywords",
  // A list item's marker as last written; the plain text leaves it out.
  "listtext", "pntext", "pn",
]);

const rtfSymbols: Record<string, string> = {
  par: "\n", line: "\u2028", tab: "\t", page: "\f", cell: "\n", emdash: "—", endash: "–",
  lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", bullet: "•", emspace: "\u2003",
  enspace: "\u2002", qmspace: "\u2005", zwj: "\u200D", zwnj: "\u200C", zwbo: "\u200B", zwnbo: "\uFEFF",
  ltrmark: "\u200E", rtlmark: "\u200F",
};

/** RTF's \ansicpg code pages, as WHATWG encoding labels. */
function codePageLabel(codePage: number): string {
  if (codePage >= 1250 && codePage <= 1258) return `windows-${codePage}`;
  return { 874: "windows-874", 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 10000: "macintosh" }[codePage]
    ?? "windows-1252";
}

const charsetCodePages: Partial<Record<number, number>> = {
  77: 10000, 128: 932, 129: 949, 134: 936, 136: 950, 161: 1253, 162: 1254,
  163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250,
};

type Destination = "none" | "possible" | "starred";

/** The text of an RTF document. Throws when the data is not RTF. */
export function rtfText(data: Uint8Array): string {
  const ascii = (start: number, end: number): string => new TextDecoder("latin1").decode(data.subarray(start, end));
  if (!ascii(0, 5).startsWith("{\\rtf")) throw new Error("Not an RTF document.");
  let text = "";
  let bytes: number[] = [];
  /** Per group: whether its text is skipped, and how many characters after each \u are its fallback. */
  let group = { skip: false, unicodeSkip: 1, encoding: "windows-1252", fontTable: false, font: undefined as number | undefined };
  let defaultFont: number | undefined;
  const fonts = new Map<number, { charset?: number; codePage?: number }>();
  const groups: (typeof group)[] = [];
  /** At the start of a group, where a destination word (after an optional \*) may come. */
  let destination: Destination = "none";
  let fallbackLeft = 0;
  let position = 0;

  const flushBytes = (): void => {
    if (bytes.length === 0) return;
    const font = group.font ?? defaultFont;
    const info = font === undefined ? undefined : fonts.get(font);
    const codePage = info?.codePage ?? (info?.charset === undefined ? undefined : charsetCodePages[info.charset]);
    text += new TextDecoder(codePage === undefined ? group.encoding : codePageLabel(codePage)).decode(new Uint8Array(bytes));
    bytes = [];
  };
  const emit = (characters: string): void => {
    if (fallbackLeft > 0) fallbackLeft--;
    else if (!group.skip) {
      flushBytes();
      text += characters;
    }
  };
  const emitByte = (byte: number): void => {
    if (fallbackLeft > 0) fallbackLeft--;
    else if (!group.skip) bytes.push(byte);
  };
  const isLetter = (byte: number | undefined): boolean =>
    byte !== undefined && ((byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a));
  const isDigit = (byte: number | undefined): boolean => byte !== undefined && byte >= 0x30 && byte <= 0x39;

  while (position < data.length) {
    const byte = data[position] as number;
    position++;
    const atDestination: Destination = destination;
    destination = "none";
    if (byte === 0x7b) {
      flushBytes();
      groups.push(group);
      group = { ...group };
      fallbackLeft = 0;
      destination = "possible";
    } else if (byte === 0x7d) {
      flushBytes();
      group = groups.pop() ?? group;
      fallbackLeft = 0;
      if (groups.length === 0) break; // Only the root RTF group is read.
    } else if (byte === 0x0d || byte === 0x0a) {
      destination = atDestination;
    } else if (byte !== 0x5c) {
      emitByte(byte);
    } else if (isLetter(data[position])) {
      const wordStart = position;
      while (isLetter(data[position])) position++;
      const word = ascii(wordStart, position);
      const parameterStart = position;
      if (data[position] === 0x2d) position++;
      while (isDigit(data[position])) position++;
      const parameter = /^-?\d+$/u.test(ascii(parameterStart, position)) ? Number.parseInt(ascii(parameterStart, position), 10) : undefined;
      if (data[position] === 0x20) position++;
      if (atDestination === "starred" || (atDestination === "possible" && skippedDestinations.has(word))) {
        group.skip = true;
        if (word === "fonttbl" && atDestination === "possible") group.fontTable = true;
      } else if (word === "bin" && parameter !== undefined) {
        // Malformed lengths are ignored. Never rewind or skip beyond the input.
        if (Number.isSafeInteger(parameter) && parameter >= 0 && parameter <= data.length - position) position += parameter;
      } else if (group.fontTable && word === "f" && parameter !== undefined) {
        group.font = parameter;
        if (!fonts.has(parameter)) fonts.set(parameter, {});
      } else if (group.fontTable && group.font !== undefined && parameter !== undefined && (word === "fcharset" || word === "cpg")) {
        const font = fonts.get(group.font) ?? {};
        if (word === "fcharset") font.charset = parameter;
        else font.codePage = parameter;
        fonts.set(group.font, font);
      } else if (group.skip) {
        continue;
      } else if (word === "deff" && parameter !== undefined) {
        flushBytes();
        defaultFont = parameter;
      } else if ((word === "f" && parameter !== undefined) || word === "plain") {
        flushBytes();
        group.font = word === "plain" ? undefined : parameter;
      } else if ((word === "ansicpg" && parameter !== undefined) || word === "mac" || word === "ansi") {
        flushBytes();
        group.encoding = word === "mac" ? "macintosh" : word === "ansi" ? "windows-1252" : codePageLabel(parameter ?? 1252);
      } else if (word === "uc" && parameter !== undefined) {
        if (Number.isSafeInteger(parameter) && parameter >= 0) group.unicodeSkip = parameter;
      } else if (word === "u" && parameter !== undefined) {
        if (Number.isInteger(parameter) && parameter >= -32_768 && parameter <= 65_535) {
          emit(String.fromCharCode(parameter < 0 ? parameter + 65_536 : parameter));
          fallbackLeft = group.unicodeSkip;
        }
      } else {
        const symbol = Object.hasOwn(rtfSymbols, word) ? rtfSymbols[word] : undefined;
        if (symbol !== undefined) emit(symbol);
      }
    } else {
      const symbol = data[position];
      position++;
      if (symbol === 0x2a) {
        if (atDestination === "possible") destination = "starred";
      } else if (symbol === 0x27) {
        const code = Number.parseInt(ascii(position, position + 2), 16);
        position += 2;
        if (!Number.isNaN(code)) emitByte(code);
      } else if (symbol === 0x0a || symbol === 0x0d) {
        emit("\n");
      } else if (symbol === 0x7e) {
        emit("\u00A0");
      } else if (symbol === 0x5f) {
        emit("\u2011");
      } else if (symbol === 0x2d) {
        if (fallbackLeft > 0) fallbackLeft--;
      } else if (symbol === 0x5c || symbol === 0x7b || symbol === 0x7d) {
        emit(String.fromCharCode(symbol));
      }
    }
  }
  if (groups.length !== 0) throw new Error("Unclosed RTF group.");
  flushBytes();
  return text;
}

// HTML

const blockElements = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "center", "dd", "details", "dialog", "dir", "div", "dl",
  "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup",
  "hr", "html", "legend", "li", "main", "menu", "nav", "ol", "p", "pre", "section", "summary", "table", "td", "th", "tr",
  "ul",
]);
const tableParts = new Set(["caption", "td", "th", "tr"]);
/** Elements whose line breaks are U+2028, inside one paragraph. */
const paragraphElements = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6"]);
const hiddenElements = new Set(["head", "script", "style", "title", "noscript", "template", "iframe", "object", "svg", "math"]);
const voidElements = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const listBullets = ["•", "◦", "▪"];

/** The text of an HTML page, laid out as plain text. */
export function htmlText(html: string): string {
  let text = "";
  let lineHasContent = false;
  /** The line holds only a list item's marker, which the item's first block continues. */
  let afterMarker = false;
  let tableDepth = 0;
  let pendingSpace = false;
  let pendingBreaks = 0;
  const hidden: string[] = [];
  let preDepth = 0;
  let paragraphDepth = 0;
  const blocks: { name: string; hasContent: boolean }[] = [];
  const lists: { ordered: boolean; next: number }[] = [];

  const markContent = (): void => {
    for (const block of blocks) block.hasContent = true;
  };
  const emit = (characters: string): void => {
    if (pendingBreaks > 0) {
      text += "\u2028".repeat(pendingBreaks);
      pendingBreaks = 0;
      pendingSpace = false;
    }
    if (pendingSpace && lineHasContent) text += " ";
    pendingSpace = false;
    text += characters;
    lineHasContent = true;
    afterMarker = false;
    markContent();
  };
  const endLine = (): void => {
    text += "\n";
    lineHasContent = false;
    pendingSpace = false;
  };
  const startBlock = (name: string): void => {
    pendingBreaks = 0;
    if (lineHasContent && !afterMarker) endLine();
    pendingSpace = false;
    blocks.push({ name, hasContent: false });
  };
  const endBlock = (name: string): void => {
    const index = blocks.findLastIndex((block) => block.name === name);
    if (index < 0) return;
    for (const block of blocks.splice(index).reverse()) {
      pendingBreaks = 0;
      if (lineHasContent || !block.hasContent) {
        endLine();
        markContent();
      }
    }
  };

  // Table parts outside a table are dropped by HTML's parser.
  const isBlock = (name: string): boolean => blockElements.has(name) && (tableDepth > 0 || !tableParts.has(name));
  const addText = (raw: string): void => {
    if (hidden.length > 0) return;
    const decoded = decodeHTMLEntities(raw);
    if (preDepth > 0) {
      for (const [index, line] of decoded.split("\n").entries()) {
        if (index > 0) endLine();
        if (line !== "") emit(line);
      }
      return;
    }
    for (const word of decoded.split(/([ \t\n\r\f]+)/u)) {
      if (word === "") continue;
      if (/^[ \t\n\r\f]/u.test(word)) pendingSpace = true;
      else emit(word);
    }
  };

  const startTag = (name: string, attributes: string, selfClosing: boolean): void => {
    const style = /(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(attributes);
    const displayNone = /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/iu.test(style?.[1] ?? style?.[2] ?? style?.[3] ?? "");
    if (hidden.length > 0 || hiddenElements.has(name) || displayNone) {
      // HTML ignores a self-closing slash on ordinary (non-void) elements, including script.
      if (!voidElements.has(name) && !(selfClosing && (name === "svg" || name === "math"))) hidden.push(name);
      return;
    }
    if (name === "br") {
      if (paragraphDepth > 0) {
        pendingBreaks++;
        pendingSpace = false;
      } else {
        endLine();
        markContent();
      }
      return;
    }
    if (name === "img") {
      emit("￼");
      return;
    }
    if (!isBlock(name)) return;
    startBlock(name);
    if (name === "table") tableDepth++;
    if (name === "hr") {
      endBlock(name);
      return;
    }
    if (paragraphElements.has(name)) paragraphDepth++;
    if (name === "pre") preDepth++;
    if (name === "ul" || name === "ol") {
      const start = name === "ol" ? Number.parseInt(/\bstart\s*=\s*["']?(-?\d+)/iu.exec(attributes)?.[1] ?? "1", 10) : 1;
      lists.push({ ordered: name === "ol", next: Number.isSafeInteger(start) ? start : 1 });
    }
    if (name === "li") {
      const list = lists.at(-1);
      if (list) {
        emit(list.ordered ? `\t${list.next}\t` : `\t${listBullets[Math.min(lists.length, listBullets.length) - 1]}\t`);
        list.next++;
        pendingSpace = false;
        afterMarker = true;
      }
    }
  };

  const endTag = (name: string): void => {
    if (hidden.length > 0) {
      const index = hidden.lastIndexOf(name);
      if (index >= 0) hidden.length = index;
      return;
    }
    if (hiddenElements.has(name) || !isBlock(name) || !blocks.some((block) => block.name === name)) return;
    endBlock(name);
    if (name === "table") tableDepth = Math.max(0, tableDepth - 1);
    if (paragraphElements.has(name)) paragraphDepth = Math.max(0, paragraphDepth - 1);
    if (name === "pre") preDepth = Math.max(0, preDepth - 1);
    if (name === "ul" || name === "ol") lists.pop();
  };

  let position = 0;
  while (position < html.length) {
    const next = html.indexOf("<", position);
    if (next < 0) {
      addText(html.slice(position));
      break;
    }
    if (next > position) addText(html.slice(position, next));
    position = next;
    if (html.startsWith("<!--", position)) {
      const end = html.indexOf("-->", position + 4);
      position = end < 0 ? html.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/u.exec(html.slice(position));
    if (!tag) {
      if (/^<[!?/]/u.test(html.slice(position, position + 2))) {
        const end = html.indexOf(">", position);
        position = end < 0 ? html.length : end + 1;
      } else {
        addText("<");
        position++;
      }
      continue;
    }
    position += tag[0].length;
    const name = (tag[2] as string).toLowerCase();
    const attributes = tag[3] ?? "";
    if (tag[1] === "/") {
      endTag(name);
      continue;
    }
    startTag(name, attributes, voidElements.has(name) || attributes.trimEnd().endsWith("/"));
    if (name === "pre" && html[position] === "\n") position++;
    // Raw text elements end only at their own end tag.
    if (name === "script" || name === "style" || name === "textarea" || name === "title") {
      const closing = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])[^>]*>`, "giu");
      closing.lastIndex = position;
      const end = closing.exec(html)?.index ?? -1;
      const content = html.slice(position, end < 0 ? html.length : end);
      if (name === "textarea") addText(content);
      position = end < 0 ? html.length : end;
    }
  }
  return text;
}

// The HTML numeric-reference replacement table for the Windows-1252 C1 range.
const c1 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ";

function decodeHTMLEntities(text: string): string {
  // A name is at most 32 characters (including the semicolon). Consume the
  // longest defined name, including the legacy spellings without semicolons.
  return text.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]{0,30};?))/gu, (match, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) {
      for (let length = name.length; length > 0; length--) {
        const prefix = name.slice(0, length);
        if (Object.hasOwn(htmlEntities, prefix)) return (htmlEntities[prefix] as string) + name.slice(length);
      }
      return match;
    }
    const code = Number.parseInt((hex ?? decimal) as string, hex !== undefined ? 16 : 10);
    if (code >= 0x80 && code <= 0x9f) return c1[code - 0x80] as string;
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "�";
  });
}

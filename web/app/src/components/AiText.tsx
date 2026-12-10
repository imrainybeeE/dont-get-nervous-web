// AI replies come as Markdown. This shows a safe subset as React elements (never as HTML); anything else stays literal,
// and a marker that hasn't closed yet (a reply still streaming) shows as typed until it does.
import type { ReactNode } from "react";

type Block =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; text: string }
  | { kind: "bullets"; items: string[] }
  | { kind: "numbers"; items: string[]; start: number }
  | { kind: "quote"; lines: string[] };

const headingLine = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const bulletLine = /^[ \t]*[-*•][ \t]+(.*)$/;
const numberLine = /^[ \t]*(\d{1,9})[.)][ \t]+(.*)$/;
const quoteLine = /^ {0,3}>[ \t]?(.*)$/;

export function aiBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | undefined;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim()) { open = undefined; continue; }
    const heading = headingLine.exec(line);
    const bullet = bulletLine.exec(line);
    const number = numberLine.exec(line);
    const quote = quoteLine.exec(line);
    if (quote) {
      if (open?.kind !== "quote") blocks.push(open = { kind: "quote", lines: [] });
      open.lines.push(quote[1]!);
    } else if (heading) {
      blocks.push({ kind: "heading", text: heading[1]! });
      open = undefined;
    } else if (bullet) {
      if (open?.kind !== "bullets") blocks.push(open = { kind: "bullets", items: [] });
      open.items.push(bullet[1]!);
    } else if (number) {
      if (open?.kind !== "numbers") blocks.push(open = { kind: "numbers", items: [], start: Number(number[1]) });
      open.items.push(number[2]!);
    } else if (open?.kind === "bullets" || open?.kind === "numbers") {
      const items = open.items;
      items[items.length - 1] += "\n" + line.trim();
    } else {
      if (open?.kind !== "paragraph") blocks.push(open = { kind: "paragraph", lines: [] });
      open.lines.push(line);
    }
  }
  return blocks;
}

const wordCharacter = /[\p{L}\p{N}]/u;

/** Where the marker opened at `from` closes, or -1. Its text can't start or end with a space. */
function closing(text: string, from: number, marker: string): number {
  const start = from + marker.length;
  if (start >= text.length || /\s/.test(text[start]!)) return -1;
  for (let at = text.indexOf(marker, start + 1); at >= 0; at = text.indexOf(marker, at + 1)) {
    if (/\s/.test(text[at - 1]!)) continue;
    // A single * or _ can't close on half of a double one.
    if (marker.length === 1 && (text[at + 1] === marker || text[at - 1] === marker)) continue;
    if (marker[0] === "_" && wordCharacter.test(text[at + marker.length] ?? "")) continue;
    return at;
  }
  return -1;
}

function inline(text: string, key = ""): ReactNode[] {
  const nodes: ReactNode[] = [];
  let plain = "";
  const flush = () => { if (plain) { nodes.push(plain); plain = ""; } };
  for (let at = 0; at < text.length;) {
    const character = text[at]!;
    if (character === "`") {
      const end = text.indexOf("`", at + 1);
      if (end > at + 1) { plain += text.slice(at + 1, end); at = end + 1; continue; }
    } else if (character === "\n") {
      flush();
      nodes.push(<br key={`${key}br${at}`}/>);
      at++;
      continue;
    } else if (character === "*" || character === "_") {
      const inWord = character === "_" && wordCharacter.test(text[at - 1] ?? "");
      const double = text[at + 1] === character;
      const marker = double ? character + character : character;
      const end = inWord ? -1 : closing(text, at, marker);
      if (end >= 0) {
        flush();
        const inner = inline(text.slice(at + marker.length, end), `${key}${at}.`);
        nodes.push(double ? <b key={`${key}b${at}`}>{inner}</b> : <i key={`${key}i${at}`}>{inner}</i>);
        at = end + marker.length;
        continue;
      }
      if (double) { plain += marker; at += 2; continue; }
    }
    plain += character;
    at++;
  }
  flush();
  return nodes;
}

/** AI text as paragraphs, lists and emphasis. */
export function AiText({ text }: { text: string }) {
  return <>{aiBlocks(text).map((block, index) => {
    switch (block.kind) {
      case "paragraph": return <p key={index}>{inline(block.lines.join("\n"))}</p>;
      case "heading": return <p key={index}><b>{inline(block.text)}</b></p>;
      case "bullets": return <ul key={index}>{block.items.map((item, at) => <li key={at}>{inline(item)}</li>)}</ul>;
      case "numbers": return <ol key={index} start={block.start === 1 ? undefined : block.start}>{block.items.map((item, at) => <li key={at}>{inline(item)}</li>)}</ol>;
      case "quote": return <blockquote key={index}>{inline(block.lines.join("\n"))}</blockquote>;
    }
  })}</>;
}

/** AI text inside a heading or another line of text: emphasis and line breaks only. */
export function AiInline({ text }: { text: string }) {
  return <>{inline(text.trim())}</>;
}

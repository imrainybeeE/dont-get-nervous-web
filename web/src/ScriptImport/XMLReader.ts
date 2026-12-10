// A small XML reader with namespace processing: it walks the text once and reports elements (local name and
// namespace URI) and character data to a delegate. It needs no DOM, so it runs in workers and in Node. It never loads
// external entities; a DTD is skipped, so entities it declares are errors. CDATA sections go to their own callback.

export interface XMLDelegate {
  didStartElement?(name: string, namespaceURI: string | undefined, attributes: [qualifiedName: string, value: string][]): void;
  didEndElement?(name: string, namespaceURI: string | undefined): void;
  foundCharacters?(text: string): void;
  foundCDATA?(text: string): void;
}

export class XMLError extends Error {
  constructor(message: string, offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = "XMLError";
  }
}

const xmlNamespace = "http://www.w3.org/XML/1998/namespace";
const predefinedEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const nameEnd = /[\s/>=]/u;
// XML 1.0 NameStartChar and NameChar, with namespace colons handled separately.
const ncName = /^[A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}][A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}\-.0-9\u00B7\u0300-\u036F\u203F-\u2040]*$/u;

/** Reads a whole document, calling the delegate as it goes; throws `XMLError` when the document is not well formed. */
export function parseXML(text: string, delegate: XMLDelegate): void {
  const source = text.replace(/\r\n?/gu, "\n");
  for (const scalar of source) {
    if (!isXMLCharacter(scalar.codePointAt(0) as number)) throw new XMLError("invalid literal XML character", 0);
  }
  type NamespaceChange = { prefix: string; previous: string | undefined; existed: boolean };
  const open: { qualifiedName: string; changes: NamespaceChange[] }[] = [];
  const scope = new Map<string, string | undefined>([["xml", xmlNamespace]]);
  // Remember only the declarations made by an element, not every inherited binding.
  // Copying the whole map at every level takes quadratic memory for nested namespaces.
  const restore = (changes: NamespaceChange[]): void => {
    for (const { prefix, previous, existed } of changes.reverse()) {
      if (existed) scope.set(prefix, previous);
      else scope.delete(prefix);
    }
  };
  let position = source.startsWith("\uFEFF") ? 1 : 0;
  let sawRoot = false;

  const skipPast = (terminator: string): string => {
    const end = source.indexOf(terminator, position);
    if (end < 0) fail(`missing "${terminator}"`);
    const skipped = source.slice(position, end);
    position = end + terminator.length;
    return skipped;
  };
  const resolve = (qualifiedName: string, isAttribute: boolean): [string, string | undefined] => {
    const colon = qualifiedName.indexOf(":");
    if (colon < 0) return [qualifiedName, isAttribute ? undefined : scope.get("")];
    const prefix = qualifiedName.slice(0, colon);
    if (!scope.has(prefix)) fail(`undeclared namespace prefix "${prefix}"`);
    return [qualifiedName.slice(colon + 1), scope.get(prefix)];
  };

  while (position < source.length) {
    const next = source.indexOf("<", position);
    const textEnd = next < 0 ? source.length : next;
    if (textEnd > position) {
      const raw = source.slice(position, textEnd);
      if (raw.includes("]]>")) fail("CDATA terminator in character data");
      if (open.length > 0) delegate.foundCharacters?.(decodeEntities(raw, position));
      else if (/\S/u.test(raw)) fail("text outside the root element");
      position = textEnd;
      continue;
    }
    if (source.startsWith("<!--", position)) {
      position += 4;
      skipPast("-->");
    } else if (source.startsWith("<![CDATA[", position)) {
      if (open.length === 0) fail("CDATA outside the root element");
      position += 9;
      const cdata = skipPast("]]>");
      if (delegate.foundCDATA) delegate.foundCDATA(cdata);
      else delegate.foundCharacters?.(cdata);
    } else if (source.startsWith("<?", position)) {
      position += 2;
      skipPast("?>");
    } else if (source.startsWith("<!DOCTYPE", position)) {
      if (sawRoot) fail("DOCTYPE after the root element");
      skipDoctype();
    } else if (source.startsWith("</", position)) {
      const start = position;
      position += 2;
      const qualifiedName = skipPast(">").trimEnd();
      const element = open.pop();
      if (!element || element.qualifiedName !== qualifiedName) fail(`mismatched end tag "${qualifiedName}"`, start);
      const [name, namespaceURI] = resolve(qualifiedName, false);
      delegate.didEndElement?.(name, namespaceURI);
      restore(element.changes);
    } else {
      readStartTag();
    }
  }
  if (open.length > 0) fail("unclosed element");
  if (!sawRoot) fail("no root element");

  function fail(message: string, at = position): never {
    throw new XMLError(message, at);
  }

  function skipDoctype(): void {
    let depth = 0;
    for (; position < source.length; position++) {
      const character = source[position];
      if (character === "[") depth++;
      else if (character === "]") depth--;
      else if (character === ">" && depth === 0) {
        position++;
        return;
      }
    }
    fail("unclosed DOCTYPE");
  }

  function readStartTag(): void {
    const start = position;
    if (sawRoot && open.length === 0) fail("content after the root element");
    position++;
    const qualifiedName = readName();
    const attributes: [string, string][] = [];
    const seenAttributes = new Set<string>();
    for (;;) {
      const beforeSpace = position;
      skipSpace();
      if (source.startsWith("/>", position) || source[position] === ">") break;
      if (position >= source.length) fail("unclosed start tag", start);
      if (beforeSpace === position) fail("missing whitespace before attribute");
      if (attributes.length >= 65_536) fail("too many attributes");
      const attribute = readName();
      skipSpace();
      if (source[position] !== "=") fail(`attribute "${attribute}" has no value`);
      position++;
      skipSpace();
      const quote = source[position];
      if (quote !== '"' && quote !== "'") fail(`attribute "${attribute}" is not quoted`);
      position++;
      const valueStart = position;
      const raw = skipPast(quote);
      if (raw.includes("<")) fail("< in an attribute value", valueStart);
      if (seenAttributes.has(attribute)) fail('repeated attribute "' + attribute + '"');
      seenAttributes.add(attribute);
      attributes.push([attribute, decodeEntities(raw.replace(/[\t\n]/gu, " "), valueStart)]);
    }
    const isEmpty = source[position] === "/";
    if (open.length >= 8192) fail("excessive element nesting");
    position += isEmpty ? 2 : 1;

    const changes: NamespaceChange[] = [];
    for (const [attribute, value] of attributes) {
      if (attribute !== "xmlns" && !attribute.startsWith("xmlns:")) continue;
      const prefix = attribute === "xmlns" ? "" : attribute.slice(6);
      changes.push({ prefix, previous: scope.get(prefix), existed: scope.has(prefix) });
      scope.set(prefix, attribute === "xmlns" && value === "" ? undefined : value);
    }
    for (const [attribute] of attributes) if (!attribute.startsWith("xmlns")) resolve(attribute, true);
    const [name, namespaceURI] = resolve(qualifiedName, false);
    sawRoot = true;
    delegate.didStartElement?.(name, namespaceURI, attributes.filter(([attribute]) => attribute !== "xmlns" && !attribute.startsWith("xmlns:")));
    if (isEmpty) {
      delegate.didEndElement?.(name, namespaceURI);
      restore(changes);
    } else {
      open.push({ qualifiedName, changes });
    }
  }

  function readName(): string {
    const start = position;
    while (position < source.length && !nameEnd.test(source[position] as string)) position++;
    if (position === start) fail("expected a name");
    const name = source.slice(start, position);
    const parts = name.split(":");
    if (parts.length > 2 || !parts.every((part) => ncName.test(part))) fail("invalid XML name", start);
    return name;
  }

  function skipSpace(): void {
    while (position < source.length && /\s/u.test(source[position] as string)) position++;
  }
}

function decodeEntities(raw: string, offset: number): string {
  return raw.replace(/&([^;&<]*);|&/gu, (match, reference: string | undefined, at: number) => {
    if (reference === undefined) throw new XMLError("bare &", offset + at);
    const predefined = Object.hasOwn(predefinedEntities, reference) ? predefinedEntities[reference] : undefined;
    if (predefined !== undefined) return predefined;
    const number = /^#x([0-9a-fA-F]+)$/u.exec(reference)?.[1] ?? /^#([0-9]+)$/u.exec(reference)?.[1];
    if (number !== undefined) {
      const code = Number.parseInt(number, reference.startsWith("#x") ? 16 : 10);
      if (isXMLCharacter(code)) return String.fromCodePoint(code);
    }
    // Deliberate security choice: DTD-declared entities are never expanded.
    throw new XMLError('unknown entity "' + match + '"', offset + at);
  });
}

function isXMLCharacter(code: number): boolean {
  return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff)
    || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
}

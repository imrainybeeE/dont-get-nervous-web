import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

// These readers are synchronous: a Vitest timeout cannot interrupt a stuck parser.
// Run each probe in a separate process with bounded time and heap.
function boundedProbe(source: string): string {
  const result = spawnSync(process.execPath, [
    "--max-old-space-size=64", "--input-type=module", "--eval", source,
  ], { encoding: "utf8", timeout: 4_000, killSignal: "SIGKILL" });
  expect(result.error, result.stderr).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

test("negative RTF binary length cannot rewind the reader", () => {
  const module = new URL("../../src/ScriptImport/FileImport.ts", import.meta.url).href;
  const input = String.raw`{\rtf1\ansi \bin-7 Hello.}`;
  expect(boundedProbe(`
    import { fromFile } from ${JSON.stringify(module)};
    const draft = await fromFile({ name: "speech.rtf", data: new TextEncoder().encode(${JSON.stringify(input)}) });
    process.stdout.write(draft.body);
  `)).toBe("Hello.");
}, 10_000);

test("XML duplicate attribute checks stay bounded for wide elements", () => {
  const module = new URL("../../src/ScriptImport/XMLReader.ts", import.meta.url).href;
  expect(boundedProbe(`
    import { parseXML } from ${JSON.stringify(module)};
    for (const count of [1000, 2000, 4000, 60000]) {
      const attributes = Array.from({ length: count }, (_, i) => ' a' + i + '="v"').join("");
      let seen = 0;
      parseXML('<a' + attributes + '/>', {
        didStartElement(_name, _uri, attributes) { seen = attributes.length; },
      });
      if (seen !== count) throw new Error('Lost attributes');
      let rejected = false;
      try { parseXML('<a' + attributes + ' a0="duplicate"/>', {}); }
      catch (error) { rejected = error.message.includes('repeated attribute'); }
      if (!rejected) throw new Error('Accepted duplicate attribute');
    }
    process.stdout.write('ok');
  `)).toBe("ok");
}, 10_000);

test("nested XML namespace declarations use bounded memory and restore bindings", () => {
  const module = new URL("../../src/ScriptImport/XMLReader.ts", import.meta.url).href;
  expect(boundedProbe(`
    import { parseXML } from ${JSON.stringify(module)};
    const depth = 3500;
    const nested = Array.from({ length: depth }, (_, i) => '<n xmlns:p' + i + '="urn:' + i + '">').join("");
    const xml = '<root xmlns="urn:root" xmlns:p="urn:outer">' + nested +
      '<p0:leaf/><p3499:leaf/>' + '</n>'.repeat(depth) +
      '<p:leaf xmlns:p="urn:inner"/><p:leaf/><leaf xmlns=""/><leaf/></root>';
    const events = [];
    parseXML(xml, {
      didStartElement(name, uri) { if (name === "leaf") events.push(["start", uri]); },
      didEndElement(name, uri) { if (name === "leaf") events.push(["end", uri]); },
    });
    process.stdout.write(JSON.stringify(events));
  `)).toBe(JSON.stringify([
    ["start", "urn:0"], ["end", "urn:0"],
    ["start", "urn:3499"], ["end", "urn:3499"],
    ["start", "urn:inner"], ["end", "urn:inner"],
    ["start", "urn:outer"], ["end", "urn:outer"],
    ["start", undefined], ["end", undefined],
    ["start", "urn:root"], ["end", "urn:root"],
  ]));
}, 10_000);

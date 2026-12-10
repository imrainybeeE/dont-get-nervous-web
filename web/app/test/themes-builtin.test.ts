import { expect, test, vi } from "vitest";
import { AppearanceData } from "../src/data/appearance.ts";
import { builtInThemes, contrastProblems, exampleTheme, quietDesk } from "../src/theme/themes.ts";
import { exampleSeededKey, seedExampleTheme } from "../src/theme/seedExampleTheme.ts";

function store() {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  const media = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
  let n = 0;
  const data = new AppearanceData({ storage, dark: media(), reduced: media(), root: { dataset: {}, style: { setProperty: vi.fn() } as unknown as CSSStyleDeclaration },
    makeID: () => "custom-" + ++n, storageEvents: new EventTarget() });
  return { data, storage, values };
}

test("built-in themes: Quiet desk first and default, ids unique, every palette readable", () => {
  expect(builtInThemes[0]).toBe(quietDesk);
  expect(new Set(builtInThemes.map(t => t.id)).size).toBe(builtInThemes.length);
  for (const theme of [...builtInThemes, { id: "example", ...exampleTheme }]) expect(contrastProblems(theme), theme.name).toEqual([]);
  const { data } = store();
  expect(data.getSnapshot().themes.map(t => t.id)).toEqual(builtInThemes.map(t => t.id));
  expect(data.getSnapshot().theme.id).toBe(quietDesk.id);
});

test("the example theme is seeded once, as an ordinary custom theme, and stays deleted", () => {
  const { data, storage, values } = store();
  seedExampleTheme(data, storage);
  const seeded = data.getSnapshot().themes.filter(t => t.custom);
  expect(seeded.map(t => t.name)).toEqual([exampleTheme.name]);
  expect(values.get(exampleSeededKey)).toBe("1");
  seedExampleTheme(data, storage);
  expect(data.getSnapshot().themes.filter(t => t.custom)).toHaveLength(1);
  data.deleteTheme(seeded[0]!.id);
  seedExampleTheme(data, storage);
  expect(data.getSnapshot().themes.some(t => t.custom)).toBe(false);
});

test("without working storage nothing is seeded", () => {
  const { data } = store();
  seedExampleTheme(data, undefined);
  seedExampleTheme(data, { getItem: () => { throw new Error("blocked"); }, setItem: () => {} });
  expect(data.getSnapshot().themes.some(t => t.custom)).toBe(false);
});

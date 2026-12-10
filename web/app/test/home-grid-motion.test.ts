import { expect, test } from "vitest";
import { planGrid, still, type Drawn, type Place } from "../src/home/gridMotion.ts";

const at = (left: number, top: number): Place => ({ left, top, width: 200, height: 170 });
const places = (entries: [string, Place][]) => new Map(entries);
const drawnAs = (map: Record<string, Drawn> = {}) => (key: string) => map[key] ?? still;

test("a delete moves each later card from its old place to its new one, and the gone card leaves where it was", () => {
  const before = places([["a", at(240, 0)], ["b", at(480, 0)], ["c", at(720, 0)], ["d", at(0, 200)], ["cell:buddy", at(960, 0)]]);
  const after = places([["b", at(240, 0)], ["c", at(480, 0)], ["d", at(720, 0)], ["cell:buddy", at(960, 0)]]);
  expect(planGrid(before, after, drawnAs(), { primed: true })).toEqual([
    { kind: "glide", key: "b", from: { x: 240, y: 0, scale: 1, opacity: 1 }, previous: at(480, 0) },
    { kind: "glide", key: "c", from: { x: 240, y: 0, scale: 1, opacity: 1 }, previous: at(720, 0) },
    { kind: "glide", key: "d", from: { x: -720, y: 200, scale: 1, opacity: 1 }, previous: at(0, 200) },
    { kind: "leave", key: "a", place: at(240, 0) },
  ]);
});

test("a card moved again mid-glide starts from where it is drawn, not from where it was laid out", () => {
  // d was gliding from (0, 200) to (720, 0) and is drawn 300 px left and 80 px down of (720, 0) when the grid changes again.
  const before = places([["d", at(720, 0)]]);
  const after = places([["d", at(480, 0)]]);
  const [step] = planGrid(before, after, drawnAs({ d: { x: -300, y: 80, scale: 1, opacity: 1 } }), { primed: true });
  expect(step).toEqual({ kind: "glide", key: "d", from: { x: -60, y: 80, scale: 1, opacity: 1 }, previous: at(720, 0) });
  // Drawn at (420, 80) before the change, so it starts there: 480 - 60 and 0 + 80.
});

test("an entering card that moves keeps its current scale and opacity", () => {
  const [step] = planGrid(places([["n", at(0, 0)]]), places([["n", at(240, 0)]]),
    drawnAs({ n: { x: 0, y: 0, scale: .95, opacity: .6 } }), { primed: true });
  expect(step).toMatchObject({ kind: "glide", from: { x: -240, y: 0, scale: .95, opacity: .6 } });
});

test("new cards enter only once the grid has been shown, and a card that stays put does nothing", () => {
  const before = places([["a", at(240, 0)]]);
  const after = places([["a", at(240, 0)], ["copy", at(480, 0)]]);
  expect(planGrid(before, after, drawnAs(), { primed: true })).toEqual([{ kind: "enter", key: "copy" }]);
  expect(planGrid(new Map(), after, drawnAs(), { primed: false })).toEqual([]);
});

test("the dragged card is left to the pointer", () => {
  const before = places([["a", at(240, 0)], ["b", at(480, 0)]]);
  const after = places([["a", at(480, 0)], ["b", at(240, 0)]]);
  expect(planGrid(before, after, drawnAs(), { primed: true, skip: "a" }).map(step => step.key)).toEqual(["b"]);
});

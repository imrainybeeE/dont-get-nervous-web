import { canonical, fullLowercased } from "../Support/Text.ts";
import type { ScriptDocument } from "./ScriptDocument.ts";

/** Carries per-token data (mastery, notes) across script edits: tokens that survive an edit keep their data. */
export const TokenRemap = {
  /** For each token in `old`, the index of the same token in `new`, or undefined if it was removed or changed. */
  mapDocuments(old: ScriptDocument, next: ScriptDocument): (number | undefined)[] {
    return TokenRemap.map(
      old.tokens.map((t) => fullLowercased(t.text)),
      next.tokens.map((t) => fullLowercased(t.text)),
    );
  },

  map(old: readonly string[], next: readonly string[]): (number | undefined)[] {
    const result = new Array<number | undefined>(old.length).fill(undefined);
    const { removed, inserted } = difference(old.map(canonical), next.map(canonical));
    let newIndex = 0;
    for (let oldIndex = 0; oldIndex < old.length; oldIndex++) {
      if (removed.has(oldIndex)) continue;
      while (inserted.has(newIndex)) newIndex += 1;
      result[oldIndex] = newIndex;
      newIndex += 1;
    }
    return result;
  },
};

// A Myers diff, kept step for step so that, when several minimal diffs exist, it always picks the same
// one: a linear-space Myers diff, which trims the
// shared start and end, then splits around a middle snake found by searching from both ends.

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Edit {
  insertion: boolean;
  offset: number;
}

const width = (r: Rect): number => r.right - r.left;
const height = (r: Rect): number => r.bottom - r.top;
const size = (r: Rect): number => width(r) + height(r);
const delta = (r: Rect): number => width(r) - height(r);
const isOdd = (r: Rect): boolean => delta(r) % 2 !== 0;
const maxDepth = (r: Rect): number => Math.trunc((size(r) + 1) / 2);

function shrunk(box: Rect, a: readonly string[], b: readonly string[]): Rect {
  const r = { ...box };
  while (r.left < r.right && r.top < r.bottom && a[r.left] === b[r.top]) {
    r.left += 1;
    r.top += 1;
  }
  while (r.right > r.left && r.bottom > r.top && a[r.right - 1] === b[r.bottom - 1]) {
    r.right -= 1;
    r.bottom -= 1;
  }
  return r;
}

/** The k-vectors, indexed by diagonal. Every read is of a diagonal the same search wrote one depth earlier. */
class KVector {
  readonly #values = new Map<number, number>();
  get(index: number): number {
    return this.#values.get(index) ?? 0;
  }
  set(index: number, value: number): void {
    this.#values.set(index, value);
  }
}

type Found = [Edit, Rect];

function forwardSearch(box: Rect, depth: number, a: readonly string[], b: readonly string[], forward: KVector, backward: KVector): Found | undefined {
  for (let k = depth; k >= -depth; k -= 2) {
    let newRight: number;
    let newLeft: number;
    let isInsertion: boolean;
    let editIndex: number;
    let newBottom: number;
    if (k === -depth || (k !== depth && forward.get(k - 1) < forward.get(k + 1))) {
      newRight = forward.get(k + 1);
      newLeft = newRight;
      newBottom = box.top + (newRight - box.left) - k;
      isInsertion = true;
      editIndex = newBottom - 1;
    } else {
      newLeft = forward.get(k - 1);
      newRight = newLeft + 1;
      newBottom = box.top + (newRight - box.left) - k;
      isInsertion = false;
      editIndex = newLeft;
    }
    const newTop = depth === 0 || newRight !== newLeft ? newBottom : newBottom - 1;
    while (newRight < box.right && newBottom < box.bottom && a[newRight] === b[newBottom]) {
      newRight += 1;
      newBottom += 1;
    }
    forward.set(k, newRight);
    if (!isOdd(box)) continue;
    const c = k - delta(box);
    if (c >= -(depth - 1) && c <= depth - 1 && newBottom >= backward.get(c)) {
      return [{ insertion: isInsertion, offset: editIndex }, { left: newLeft, top: newTop, right: newRight, bottom: newBottom }];
    }
  }
  return undefined;
}

function backwardSearch(box: Rect, depth: number, a: readonly string[], b: readonly string[], forward: KVector, backward: KVector): Found | undefined {
  for (let c = depth; c >= -depth; c -= 2) {
    const k = c + delta(box);
    let newTop: number;
    let newBottom: number;
    let isInsertion: boolean;
    let editIndex: number;
    let newLeft: number;
    if (c === -depth || (c !== depth && backward.get(c - 1) > backward.get(c + 1))) {
      newTop = backward.get(c + 1);
      newBottom = newTop;
      newLeft = box.left + (newTop - box.top) + k;
      isInsertion = false;
      editIndex = newLeft;
    } else {
      newBottom = backward.get(c - 1);
      newTop = newBottom - 1;
      newLeft = box.left + (newTop - box.top) + k;
      isInsertion = true;
      editIndex = newTop;
    }
    const newRight = depth === 0 || newTop !== newBottom ? newLeft : newLeft + 1;
    while (newLeft > box.left && newTop > box.top && a[newLeft - 1] === b[newTop - 1]) {
      newLeft -= 1;
      newTop -= 1;
    }
    backward.set(c, newTop);
    if (isOdd(box)) continue;
    if (k >= -depth && k <= depth && newLeft <= forward.get(k)) {
      return [{ insertion: isInsertion, offset: editIndex }, { left: newLeft, top: newTop, right: newRight, bottom: newBottom }];
    }
  }
  return undefined;
}

function middleSnake(box: Rect, a: readonly string[], b: readonly string[]): [Edit | undefined, Rect | undefined] {
  if (size(box) <= 1) {
    if (size(box) === 0) return [undefined, undefined];
    return width(box) === 1 ? [{ insertion: false, offset: box.left }, undefined] : [{ insertion: true, offset: box.top }, undefined];
  }
  const forward = new KVector();
  const backward = new KVector();
  forward.set(1, box.left);
  backward.set(1, box.bottom);
  for (let depth = 0; depth <= maxDepth(box); depth++) {
    if (isOdd(box)) {
      const found = forwardSearch(box, depth, a, b, forward, backward);
      if (found) return found;
      backwardSearch(box, depth, a, b, forward, backward);
    } else {
      forwardSearch(box, depth, a, b, forward, backward);
      const found = backwardSearch(box, depth, a, b, forward, backward);
      if (found) return found;
    }
  }
  throw new Error("TokenRemap: the middle snake search ended without meeting");
}

function difference(a: readonly string[], b: readonly string[]): { removed: Set<number>; inserted: Set<number> } {
  const removed = new Set<number>();
  const inserted = new Set<number>();
  const stack: Rect[] = [];
  let current = shrunk({ left: 0, top: 0, right: a.length, bottom: b.length }, a, b);
  for (;;) {
    const [edit, snake] = middleSnake(current, a, b);
    if (edit) (edit.insertion ? inserted : removed).add(edit.offset);
    if (!snake) {
      const next = stack.pop();
      if (!next) return { removed, inserted };
      current = next;
      continue;
    }
    const head = shrunk({ left: current.left, top: current.top, right: snake.left, bottom: snake.top }, a, b);
    const tail = shrunk({ left: snake.right, top: snake.bottom, right: current.right, bottom: current.bottom }, a, b);
    current = head;
    stack.push(tail);
  }
}

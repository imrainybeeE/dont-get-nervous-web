export interface Rect { left: number; top: number; right: number; bottom: number }

/** The order with `id` moved to `index` (clamped). */
export function moveTo(order: readonly string[], id: string, index: number): string[] {
  const rest = order.filter(other => other !== id);
  if (rest.length === order.length) return [...order];
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, id);
  return rest;
}

export const moveBy = (order: readonly string[], id: string, by: number) => moveTo(order, id, order.indexOf(id) + by);

/** The slot a dragged card's centre is over; outside every slot, the nearest one. */
export function slotAt(slots: readonly Rect[], x: number, y: number): number {
  let best = -1, distance = Infinity;
  slots.forEach((slot, index) => {
    const dx = x < slot.left ? slot.left - x : x > slot.right ? x - slot.right : 0;
    const dy = y < slot.top ? slot.top - y : y > slot.bottom ? y - slot.bottom : 0;
    const d = Math.hypot(dx, dy);
    if (d < distance) { distance = d; best = index; }
  });
  return best;
}

export const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

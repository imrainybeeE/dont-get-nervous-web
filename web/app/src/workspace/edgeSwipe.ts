// iPad and phone: swipe in from the left edge for the sidebar, from the right edge for the coach, and swipe an open
// panel back towards its edge to close it. A mostly vertical move is a scroll and is left alone.
interface EdgeSwipeOptions {
  root: HTMLElement;
  sidebar: HTMLElement;
  coach: HTMLElement;
  isSideOpen(): boolean;
  isCoachOpen(): boolean;
  openSide(): void;
  openCoach(): void;
  closeSide(): void;
  closeCoach(): void;
  /** On a phone the panels lie under the slab, so a swipe anywhere may close one. */
  anywhere(): boolean;
  /** True during a take or Blackout. */
  locked(): boolean;
}

const EDGE = 24, TRIGGER = 44, SLOP = 12;

export function installEdgeSwipe(o: EdgeSwipeOptions): () => void {
  let gesture: { x: number; y: number; edge: "left" | "right" | undefined; inSide: boolean; inCoach: boolean } | undefined;
  const start = (e: TouchEvent) => {
    gesture = undefined;
    if (e.touches.length !== 1 || o.locked()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, [contenteditable], .menu, .slab-sheet, .report-sheet")) return;
    const { clientX: x, clientY: y } = e.touches[0]!;
    gesture = { x, y, edge: x <= EDGE ? "left" : x >= innerWidth - EDGE ? "right" : undefined,
      inSide: o.sidebar.contains(target), inCoach: o.coach.contains(target) };
  };
  const move = (e: TouchEvent) => {
    const g = gesture;
    if (!g || e.touches.length !== 1) return;
    const dx = e.touches[0]!.clientX - g.x, dy = e.touches[0]!.clientY - g.y;
    if (Math.abs(dy) > SLOP && Math.abs(dy) > Math.abs(dx)) { gesture = undefined; return; }
    if (Math.abs(dx) < TRIGGER || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
    gesture = undefined;
    if (dx > 0) {
      if (g.edge === "left" && !o.isSideOpen()) o.openSide();
      else if (o.isCoachOpen() && (g.inCoach || o.anywhere())) o.closeCoach();
    } else {
      if (g.edge === "right" && !o.isCoachOpen()) o.openCoach();
      else if (o.isSideOpen() && (g.inSide || o.anywhere())) o.closeSide();
    }
  };
  const end = () => { gesture = undefined; };
  o.root.addEventListener("touchstart", start, { passive: true });
  o.root.addEventListener("touchmove", move, { passive: true });
  o.root.addEventListener("touchend", end);
  o.root.addEventListener("touchcancel", end);
  return () => {
    o.root.removeEventListener("touchstart", start);
    o.root.removeEventListener("touchmove", move);
    o.root.removeEventListener("touchend", end);
    o.root.removeEventListener("touchcancel", end);
  };
}

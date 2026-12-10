// Dragging a sidebar tab to a new place. A mouse drags after a small move; touch needs a long press first, so a
// swipe still scrolls the list. The other rows slide aside to show where it will land. Alt+Up/Down does the same.
interface TabDragOptions {
  list: HTMLElement;
  /** The tab's row moved from one index to another (both in the current order). */
  onMove(from: number, to: number, byKeyboard: boolean): void;
  /** True while a tab can't move (renaming, or a take running). */
  locked(): boolean;
}

const MOUSE_SLOP = 6, TOUCH_SLOP = 8, LONG_PRESS = 350;

export function installTabDrag({ list, onMove, locked }: TabDragOptions): () => void {
  let press: { pointer: number; tab: HTMLElement; row: HTMLElement; startY: number; startX: number; touch: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;
  let drag: { rows: HTMLElement[]; from: number; to: number; tops: number[]; height: number } | undefined;
  let swallowClick = false;
  const rows = () => [...list.querySelectorAll<HTMLElement>(":scope > li")];
  const tabOf = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>(".tab") : null;

  function begin() {
    if (!press || locked()) return;
    const all = rows();
    const from = all.indexOf(press.row);
    if (from < 0 || all.length < 2) return;
    drag = { rows: all, from, to: from, tops: all.map(r => r.getBoundingClientRect().top), height: press.row.getBoundingClientRect().height };
    press.tab.setPointerCapture?.(press.pointer);
    list.dataset.dragging = "";
    press.row.dataset.dragging = "";
    if (press.touch) navigator.vibrate?.(8);
  }
  function move(y: number) {
    if (!drag || !press) return;
    const dy = y - press.startY;
    press.row.style.transform = `translateY(${dy}px)`;
    const centre = drag.tops[drag.from]! + drag.height / 2 + dy;
    let to = drag.from;
    while (to < drag.rows.length - 1 && centre > drag.tops[to + 1]! + drag.height / 2) to++;
    while (to > 0 && centre < drag.tops[to - 1]! + drag.height / 2) to--;
    drag.to = to;
    drag.rows.forEach((row, i) => {
      if (i === drag!.from) return;
      const shift = drag!.from < to && i > drag!.from && i <= to ? -drag!.height : drag!.from > to && i < drag!.from && i >= to ? drag!.height : 0;
      row.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  }
  function end(commit: boolean) {
    clearTimeout(press?.timer);
    const done = drag;
    if (done) {
      for (const row of done.rows) { row.style.transform = ""; delete row.dataset.dragging; }
      delete list.dataset.dragging;
      swallowClick = true;
      if (commit && done.to !== done.from) onMove(done.from, done.to, false);
    }
    drag = undefined; press = undefined;
  }

  const down = (e: PointerEvent) => {
    const tab = tabOf(e.target);
    if (e.button > 0 || !tab || tab.querySelector("input") || locked()) return;
    const row = tab.closest("li");
    if (!row) return;
    const touch = e.pointerType === "touch";
    press = { pointer: e.pointerId, tab, row, startY: e.clientY, startX: e.clientX, touch };
    if (touch) press.timer = setTimeout(begin, LONG_PRESS);
  };
  const moved = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointer) return;
    const far = Math.hypot(e.clientX - press.startX, e.clientY - press.startY);
    if (!drag) {
      if (press.touch) { if (far > TOUCH_SLOP) end(false); return; } // a swipe: let the list scroll
      if (far < MOUSE_SLOP) return;
      begin();
    }
    move(e.clientY);
  };
  const up = (e: PointerEvent) => { if (press && e.pointerId === press.pointer) end(true); };
  const cancel = () => end(false);
  // Once a touch drag has begun, the finger moves the tab, not the page.
  const touchMove = (e: TouchEvent) => { if (drag) e.preventDefault(); };
  const click = (e: MouseEvent) => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } };
  const contextMenu = (e: Event) => { if (press?.touch) e.preventDefault(); };
  const key = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || locked()) return;
    const tab = tabOf(e.target);
    const row = tab?.closest("li");
    const all = rows(), from = row ? all.indexOf(row as HTMLElement) : -1;
    if (from < 0) return;
    const to = from + (e.key === "ArrowUp" ? -1 : 1);
    e.preventDefault();
    if (to >= 0 && to < all.length) onMove(from, to, true);
  };
  list.addEventListener("pointerdown", down);
  list.addEventListener("pointermove", moved);
  list.addEventListener("pointerup", up);
  list.addEventListener("pointercancel", cancel);
  list.addEventListener("touchmove", touchMove, { passive: false });
  list.addEventListener("click", click, true);
  list.addEventListener("contextmenu", contextMenu);
  list.addEventListener("keydown", key);
  return () => {
    end(false);
    list.removeEventListener("pointerdown", down);
    list.removeEventListener("pointermove", moved);
    list.removeEventListener("pointerup", up);
    list.removeEventListener("pointercancel", cancel);
    list.removeEventListener("touchmove", touchMove);
    list.removeEventListener("click", click, true);
    list.removeEventListener("contextmenu", contextMenu);
    list.removeEventListener("keydown", key);
  };
}

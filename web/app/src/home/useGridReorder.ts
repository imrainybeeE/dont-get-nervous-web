import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motionPreferences } from "../motion/preferences.ts";
import { moveTo, sameOrder, slotAt } from "./reorder.ts";
import { useGridMotion } from "./useGridMotion.ts";

interface Gesture { id: string; card: HTMLElement; pointerId: number; startX: number; startY: number; grabX: number; grabY: number; x: number; y: number; threshold: number; dragging: boolean; onStart?: () => void }

// Where a slot sits in the layout, ignoring the glide animations, which would otherwise swap the order back.
function layoutRect(slot: HTMLElement) {
  const list = slot.offsetParent?.getBoundingClientRect();
  const left = (list?.left ?? 0) + slot.offsetLeft, top = (list?.top ?? 0) + slot.offsetTop;
  return { left, top, right: left + slot.offsetWidth, bottom: top + slot.offsetHeight };
}

// The dragged card is drawn relative to its own slot, which moves as the order changes.
function place(g: Gesture) {
  const slot = g.card.closest<HTMLElement>("li[data-id]");
  if (!slot) return;
  const home = layoutRect(slot);
  g.card.style.transform = `translate(${g.x - g.grabX - home.left}px, ${g.y - g.grabY - home.top}px)`;
}

/** Drag cards to reorder a grid of `li[data-id]` slots inside `list`. A card follows the pointer; the others glide
 * to their new places (useGridMotion); dropping commits the order. Pointer and touch only arm here; the card decides when. */
export function useGridReorder(list: React.RefObject<HTMLElement | null>, ids: readonly string[], commit: (order: string[]) => Promise<boolean>) {
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const order = drag && sameOrder([...drag.order].sort(), [...ids].sort()) ? drag.order : [...ids];
  useGridMotion(list, drag?.id);
  useLayoutEffect(() => { if (gesture.current?.dragging) place(gesture.current); });

  useEffect(() => {
    const moveListener = (event: PointerEvent) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId) return;
      if (!g.dragging) {
        if (Math.hypot(event.clientX - g.startX, event.clientY - g.startY) < g.threshold) return;
        g.dragging = true;
        g.onStart?.();
        g.card.dataset.dragging = "";
        setDrag({ id: g.id, order: [...ids] });
      }
      event.preventDefault();
      g.x = event.clientX; g.y = event.clientY;
      place(g);
      const slots = Array.from(list.current?.querySelectorAll<HTMLElement>("li[data-id]") ?? []);
      const rect = g.card.getBoundingClientRect();
      const index = slotAt(slots.map(layoutRect), rect.left + rect.width / 2, rect.top + rect.height / 2);
      const current = dragRef.current?.order ?? [...ids];
      const target = slots[index]?.dataset.id;
      if (target === undefined || target === g.id) return;
      const next = moveTo(current, g.id, current.indexOf(target));
      if (!sameOrder(next, current)) setDrag({ id: g.id, order: next });
    };
    const end = (event: PointerEvent) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId) return;
      gesture.current = undefined;
      if (!g.dragging) return;
      const final = dragRef.current?.order;
      const slot = g.card.closest<HTMLElement>("li[data-id]");
      const from = g.card.getBoundingClientRect(), home = slot && layoutRect(slot);
      g.card.style.transform = "";
      delete g.card.dataset.dragging;
      // Settle the card into its slot from where it was dropped.
      if (home && !motionPreferences.reduced) {
        g.card.animate([{ transform: `translate(${from.left - home.left}px, ${from.top - home.top}px)` }, { transform: "none" }], { duration: 220, easing: "ease-out" });
      }
      // The order stays on screen until the library catches up with it.
      if (final && !sameOrder(final, ids)) void commitRef.current(final).then(saved => { if (!saved) setDrag(null); });
      else setDrag(null);
    };
    // A long-press drag on touch must not also scroll the page.
    const touchMove = (event: TouchEvent) => { if (gesture.current?.dragging || gesture.current?.threshold === 10) event.preventDefault(); };
    window.addEventListener("pointermove", moveListener, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("touchmove", touchMove, { passive: false });
    return () => {
      window.removeEventListener("pointermove", moveListener);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("touchmove", touchMove);
    };
  }, [ids, list]);

  // Once the library shows the committed order, the provisional one is no longer needed.
  useEffect(() => { if (drag && !gesture.current && sameOrder(drag.order, ids)) setDrag(null); }, [drag, ids]);

  return {
    order,
    draggingID: drag?.id,
    /** Arm a drag from a pointerdown (mouse: 6 px threshold) or from a finished long press (touch: 10 px). */
    arm(id: string, card: HTMLElement, event: { pointerId: number; clientX: number; clientY: number }, touch: boolean, onStart?: () => void) {
      const rect = card.getBoundingClientRect();
      gesture.current = { id, card, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        grabX: event.clientX - rect.left, grabY: event.clientY - rect.top, x: event.clientX, y: event.clientY, threshold: touch ? 10 : 6, dragging: false, onStart };
    },
  };
}

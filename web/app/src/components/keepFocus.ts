import { useLayoutEffect, useRef, type FocusEvent } from "react";

/** Keeps focus in a region whose focused control goes away (a step's buttons, an answered offer, a removed row): after
 * any render that leaves focus on the page itself, `restore` puts it back somewhere in the region. Spread the returned
 * handlers on the region's root. */
export function useKeepFocus(active: boolean, restore: () => void) {
  const inside = useRef(false);
  const latest = useRef(restore);
  latest.current = restore;
  useLayoutEffect(() => {
    if (active && inside.current && (!document.activeElement || document.activeElement === document.body)) latest.current();
  });
  return {
    onFocus: () => { inside.current = true; },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      // Chromium reports a focused control's removal, or its becoming disabled while it waits, as a blur; WebKit reports
      // nothing. Only a control still in the page and enabled has really lost focus to somewhere else.
      const left = event.target;
      queueMicrotask(() => { if (left.isConnected && !left.matches(":disabled")) inside.current = false; });
    },
  };
}

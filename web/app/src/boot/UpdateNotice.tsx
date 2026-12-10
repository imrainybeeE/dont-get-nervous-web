// A new version of the app has installed in the background. The student chooses when to switch: typing in progress is
// saved first, and the notice steps aside while a take runs, so a take is never cut off by the reload.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activateAppUpdate } from "../registerAppWorker.ts";
import "./update.css";

export function UpdateNotice() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [problem, setProblem] = useState<string>();
  const [updating, setUpdating] = useState(false);
  const [taking, setTaking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // A take (Rehearse or Blackout) is the page's own DOM state; the notice hides for it and comes back after.
  useEffect(() => {
    if (!registration) return;
    const check = () => setTaking(!!document.querySelector('#app[data-mode="rehearse"], .bo-scene'));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-mode"] });
    return () => observer.disconnect();
  }, [registration]);
  // Other notices rise above this one while it shows: --space-notice-clear is the band it takes at the bottom of the window.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--space-notice-clear", `${Math.max(0, window.innerHeight - element.getBoundingClientRect().top)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); root.style.removeProperty("--space-notice-clear"); };
  }, [registration, taking]);
  // registerAppWorker announces a waiting worker with a cancelable event; taking it replaces the fallback button.
  useEffect(() => {
    const ready = (event: Event) => {
      event.preventDefault();
      setRegistration((event as CustomEvent<ServiceWorkerRegistration>).detail);
      setProblem(undefined);
    };
    const switched = () => setRegistration(undefined);
    window.addEventListener("dgn:update-ready", ready);
    navigator.serviceWorker?.addEventListener("controllerchange", switched);
    return () => {
      window.removeEventListener("dgn:update-ready", ready);
      navigator.serviceWorker?.removeEventListener("controllerchange", switched);
    };
  }, []);
  if (!registration || taking) return null;

  const update = async () => {
    setUpdating(true);
    setProblem(undefined);
    // Leaving the editor saves its text; give the save a moment before the page reloads.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await new Promise(resolve => setTimeout(resolve, 400));
    activateAppUpdate(registration, message => { setUpdating(false); setProblem(message); });
  };
  return <div ref={box} className="update-notice glass glass--dense" role="status">
    <p>{problem ?? "A new version of the app is ready."}</p>
    <button type="button" className="seg" onClick={() => setRegistration(undefined)}>Later</button>
    <button type="button" className="seg glass glass--tint glass--tint-inset" aria-busy={updating || undefined} disabled={updating}
      onClick={() => void update()}>{updating ? "Updating…" : "Update"}</button>
  </div>;
}

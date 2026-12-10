import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";
const getCalm = () => typeof window !== "undefined" &&
  (window.matchMedia(query).matches || document.documentElement.dataset.motion === "calm");
function subscribe(callback: () => void) {
  const media = window.matchMedia(query);
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  media.addEventListener("change", callback);
  return () => { observer.disconnect(); media.removeEventListener("change", callback); };
}
export function useCalmMotion() {
  return useSyncExternalStore(subscribe, getCalm, () => false);
}

// Motion receives the same physical spring values used by the CSS primitives.
function seconds(name: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return Number.parseFloat(value) / (value.endsWith("ms") ? 1000 : 1);
}
export function fade() { return { duration: seconds("--duration-fade") }; }
function spring(name: string) {
  const [stiffness, damping] = getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(/\s+/).map(Number);
  return { type: "spring" as const, stiffness, damping, mass: 1, opacity: fade() };
}
export const quickSpring = () => spring("--spring-menu");
export const liftSpring = () => spring("--spring-panel");
export const toastSpring = () => spring("--spring-toast");

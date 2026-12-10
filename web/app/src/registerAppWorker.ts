/** Production only: development must never cache HMR modules. */
export async function registerAppWorker(): Promise<void> {
  if (!import.meta.env.PROD || !window.isSecureContext || !("serviceWorker" in navigator)) return;
  const serviceWorker = navigator.serviceWorker;
  let registration: ServiceWorkerRegistration | undefined;
  let announced: ServiceWorker | null = null;
  let notice: HTMLButtonElement | undefined;
  const removeNotice = () => { notice?.remove(); notice = undefined; };
  const offerUpdate = () => {
    if (notice) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Update app";
    button.title = "Save your work before updating. The app will reload.";
    button.style.cssText = "position:fixed;right:1rem;bottom:calc(1rem + env(safe-area-inset-bottom));z-index:1000;padding:0.75rem 1rem;border:1px solid currentColor;border-radius:0.5rem;background:Canvas;color:CanvasText;font:inherit;cursor:pointer";
    button.addEventListener("click", () => {
      if (!window.confirm("Save any unfinished work before updating. Reload the app now?")) return;
      if (registration) activateAppUpdate(registration);
    });
    document.body.append(button);
    notice = button;
  };
  const announceWaiting = () => {
    const waiting = registration?.waiting;
    if (!waiting && announced?.state === "redundant") {
      announced = null;
      removeNotice();
    }
    if (waiting && serviceWorker.controller && announced !== waiting) {
      announced = waiting;
      // A future app-owned update control can prevent the fallback button.
      if (window.dispatchEvent(new CustomEvent("dgn:update-ready", { detail: registration, cancelable: true }))) offerUpdate();
    }
  };
  const watch = (worker: ServiceWorker | null) => {
    worker?.addEventListener("statechange", announceWaiting);
  };
  const observe = (next: ServiceWorkerRegistration) => {
    if (registration !== next) {
      registration = next;
      next.addEventListener("updatefound", () => watch(next.installing));
      watch(next.installing);
    }
    announceWaiting();
  };
  const register = async () => observe(await serviceWorker.register("/sw.js", { updateViaCache: "none" }));
  let checking = false;
  const checkForUpdate = () => {
    if (!navigator.onLine || checking) return;
    checking = true;
    void (async () => {
      // A failed first installation can remove its registration completely.
      const current = await serviceWorker.getRegistration();
      if (!current) await register();
      else {
        observe(current);
        await current.update();
        announceWaiting();
      }
    })().catch(() => { /* retry on reconnect or when returning to the app */ })
      .finally(() => { checking = false; });
  };
  window.addEventListener("online", checkForUpdate);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
  // Long-lived standalone windows may never navigate or change visibility.
  window.setInterval(() => { if (!document.hidden) checkForUpdate(); }, 5 * 60 * 1000);
  serviceWorker.addEventListener("controllerchange", removeNotice);
  await register();
}

/** Call after the user has saved their work; reload on controllerchange. onBlocked explains a refusal in the app's own
 *  words (another window is open); without it the browser's alert does. */
let activationPending = false;
export function activateAppUpdate(registration: ServiceWorkerRegistration, onBlocked?: (message: string) => void): void {
  const waiting = registration.waiting;
  if (!waiting || activationPending) return;
  activationPending = true;
  const channel = new MessageChannel();
  const reload = () => {
    cancel();
    window.location.reload();
  };
  const cancel = () => {
    activationPending = false;
    navigator.serviceWorker.removeEventListener("controllerchange", reload);
    waiting.removeEventListener("statechange", checkState);
    channel.port1.close();
  };
  const checkState = () => { if (waiting.state === "redundant") cancel(); };
  waiting.addEventListener("statechange", checkState);
  navigator.serviceWorker.addEventListener("controllerchange", reload, { once: true });
  channel.port1.onmessage = event => {
    if (event.data !== "DGN_OTHER_WINDOWS") return;
    cancel();
    const message = "Close the app's other windows or tabs, then update again.";
    if (onBlocked) onBlocked(message); else window.alert(message);
  };
  try { waiting.postMessage("DGN_ACTIVATE_UPDATE", [channel.port2]); }
  catch (error) { cancel(); console.warn("App update failed:", error); }
}

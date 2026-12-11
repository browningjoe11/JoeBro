/**
 * Installs the service worker and tracks what the app shell needs to know:
 * whether a new version is waiting, and (on Android/Chrome) the browser's own
 * "Install app" prompt so My Day can offer it.
 */

type Listener = () => void;

interface PwaState {
  /** Set when a new version is saved and waiting: call it to switch over (the page reloads). */
  applyUpdate: (() => void) | null;
  /** Chrome's install prompt, kept until the person taps Install. */
  installPrompt: InstallPromptEvent | null;
}

/** Chrome's `beforeinstallprompt` event (not in the DOM types yet). */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let state: PwaState = { applyUpdate: null, installPrompt: null };
const listeners = new Set<Listener>();

function set(patch: Partial<PwaState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function pwaSnapshot(): PwaState {
  return state;
}

export function subscribePwa(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** True when the app was opened from the home-screen icon (or launched as an installed app). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches);
}

/** True on an iPhone or iPad, where Safari has no install prompt and people use Share > Add to Home Screen. */
export function isAppleMobile(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent, touchPoints = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

/** Keeps Chrome's install prompt for the "Install the app" button. Safe to call more than once. */
export function listenForInstallPrompt() {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    set({ installPrompt: e as InstallPromptEvent });
  });
  window.addEventListener("appinstalled", () => set({ installPrompt: null }));
}

/** Shows the browser's install prompt. Resolves true when the person installed it. */
export async function promptInstall(): Promise<boolean> {
  const p = state.installPrompt;
  if (!p) return false;
  await p.prompt();
  const { outcome } = await p.userChoice;
  set({ installPrompt: null });
  return outcome === "accepted";
}

/** Registers /sw.js (production builds only) and offers new versions through `applyUpdate`. */
export function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  let reloading = false;
  // A new worker took over after "Reload": load the new version. (Not on the very first install.)
  sw.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const start = async () => {
    try {
      const reg = await sw.register("/sw.js");
      const offer = (w: ServiceWorker) => set({ applyUpdate: () => w.postMessage("skip-waiting") });
      if (reg.waiting && sw.controller) offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => {
          if (w.state === "installed" && sw.controller) offer(w);
        });
      });
      // The app can stay open all day on a phone: look for a new version whenever it comes back to the front.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => undefined);
      });
    } catch {
      // No service worker (private mode, old browser): the app still works online.
    }
  };
  if (document.readyState === "complete") void start();
  else window.addEventListener("load", () => void start(), { once: true });
}

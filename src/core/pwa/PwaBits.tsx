import { useEffect, useState, useSyncExternalStore } from "react";
import { usePersistentState } from "../../ui/usePersistentState";
import { Button } from "../../ui";
import { isAppleMobile, isStandalone, promptInstall, pwaSnapshot, subscribePwa } from "./register";
import "./pwa.css";

/** Whether the phone says it has a connection; updates when signal comes and goes. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

function usePwa() {
  return useSyncExternalStore(subscribePwa, pwaSnapshot, pwaSnapshot);
}

/** "A new version is ready" with a Reload button, pinned to the bottom of the screen. */
export function UpdateBanner() {
  const { applyUpdate } = usePwa();
  if (!applyUpdate) return null;
  return (
    <div className="pwa-update" role="status">
      <span>A new version of the app is ready.</span>
      <Button variant="primary" onClick={applyUpdate}>
        Reload
      </Button>
    </div>
  );
}

/**
 * "Put Rays FIXITOL on your home screen" on My Day: Chrome's Install button on
 * Android, the Share > Add to Home Screen steps on iPhone. Hidden once the app
 * is installed, or after "Not now".
 */
export function InstallTip() {
  const { installPrompt } = usePwa();
  const [dismissed, setDismissed] = usePersistentState("joebros.install-tip.dismissed", false);
  const apple = isAppleMobile();
  if (dismissed || isStandalone() || (!installPrompt && !apple)) return null;
  return (
    <aside className="pwa-tip" aria-label="Install the app">
      <img className="pwa-tip-icon" src="/icons/icon-192.png" alt="" width={48} height={48} />
      <div className="pwa-tip-text">
        <strong>Put Rays FIXITOL on your home screen</strong>
        {installPrompt ? (
          <span>It opens straight to My Day and works with weak signal.</span>
        ) : (
          <span>
            In Safari, tap <b>Share</b> (the square with an arrow), then <b>Add to Home Screen</b>. It opens straight to My Day and works with weak signal.
          </span>
        )}
      </div>
      <div className="pwa-tip-actions">
        {installPrompt && (
          <Button variant="primary" onClick={() => void promptInstall()}>
            Install app
          </Button>
        )}
        <Button variant="ghost" onClick={() => setDismissed(true)}>
          Not now
        </Button>
      </div>
    </aside>
  );
}

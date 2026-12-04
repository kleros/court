/**
 * The script paths of the workers Kleros Court registered: Create React App's caching worker until mid-2020, then an
 * empty one. The app registers none now.
 */
const COURT_WORKERS: ReadonlySet<string> = new Set(["/service-worker.js", "/sw.js"]);

/**
 * Boot step 5: removes this origin's registrations of Court's own workers and leaves any other. Not awaited: the app
 * starts at once, and a browser without the API, or one that refuses, keeps what it has. public/sw.js and
 * public/service-worker.js retire the same workers from their side when the browser checks them for an update.
 */
export function retireServiceWorkers(win: Window): void {
  // The try catches a synchronous throw from the serviceWorker getter (storage blocked); the .catch calls handle only
  // rejections.
  try /* NOSONAR */ {
    const container = win.navigator.serviceWorker as ServiceWorkerContainer | undefined;
    if (container === undefined) return;
    container
      .getRegistrations()
      .then((registrations) => {
        for (const registration of registrations) {
          const worker = registration.active ?? registration.waiting ?? registration.installing;
          if (worker !== null && COURT_WORKERS.has(new URL(worker.scriptURL).pathname))
            registration.unregister().catch(() => undefined);
        }
      })
      .catch(() => undefined);
  } catch {
    // A browser that blocks the API: nothing to remove.
  }
}

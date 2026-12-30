// Retires the worker Kleros Court has registered at this path since mid-2020, which the app no longer registers. That
// worker was empty, so the pages it controls already load the current app from the network: this one takes over at once
// and removes the registration, and reloads nothing. It has no fetch handler either.
self.addEventListener("install", () => {
  self.skipWaiting().catch(() => undefined);
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.registration.unregister().catch(() => undefined));
});

// Retires the worker Kleros Court registered at this path until mid-2020, which answered page loads from a cached copy
// of the app of that time. A browser that still has it fetches this file when it checks that worker for an update: this
// worker then takes over at once, removes the registration and loads each page it controls again, now from the
// network, so the page shows the current app. It has no fetch handler, so it never answers a request itself.
self.addEventListener("install", () => {
  self.skipWaiting().catch(() => undefined);
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.registration
      .unregister()
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((clients) => Promise.all(clients.map((client) => client.navigate(client.url).catch(() => undefined))))
      .catch(() => undefined),
  );
});

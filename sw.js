// The page for GitHub Pages works offline: pages/build.sh fills in the
// cache name and the file list. Every build has its own cache; the page itself
// comes from the network when there is one. A new build waits until the
// page asks for it ("Neue Fassung da").
"use strict";
const CACHE = "sandkasten-d428574";
const FILES = ["./","app.js?v=d428574","config.js?v=d428574","datenschutz.html","heads/habeck.svg","heads/habeck_hit.svg","heads/habeck_out.svg","heads/klingbeil.svg","heads/klingbeil_hit.svg","heads/klingbeil_out.svg","heads/lindner.svg","heads/lindner_hit.svg","heads/lindner_out.svg","heads/merz.svg","heads/merz_hit.svg","heads/merz_out.svg","heads/reichinnek.svg","heads/reichinnek_hit.svg","heads/reichinnek_out.svg","heads/soeder.svg","heads/soeder_hit.svg","heads/soeder_out.svg","heads/sonneborn.svg","heads/sonneborn_hit.svg","heads/sonneborn_out.svg","heads/wagenknecht.svg","heads/wagenknecht_hit.svg","heads/wagenknecht_out.svg","heads/weidel.svg","heads/weidel_hit.svg","heads/weidel_out.svg","icon-180.png","icon-512.png","icon.svg","local.js?v=d428574","manifest.webmanifest","pkg/sandkasten_wasm.js?v=d428574","pkg/sandkasten_wasm_bg.wasm?v=d428574","style.css?v=d428574"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

// A new build waits until the page says the player is in the menu.
self.addEventListener("message", (event) => {
  if (event.data === "skip") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  if (request.mode === "navigate") {
    // Fresh when online, the stored copy of the same page when not. Each page
    // is kept under its own address, so the game never turns into another one.
    event.respondWith(fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })
        .then((hit) => hit || caches.match("./"))));
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
});

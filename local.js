// The game without a server: a stand-in for the WebSocket that runs the
// rooms as WebAssembly in this tab (wasm/ in the repository). Only the page
// built for GitHub Pages loads this file and sets window.SANDKASTEN_LOCAL.
"use strict";

class LocalSocket {
  constructor(options) {
    this.readyState = 0; // CONNECTING
    this.binaryType = "arraybuffer";
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    // `stamp` makes every build fetch its own files, past any old copy.
    const stamp = options.stamp ? `?v=${options.stamp}` : "";
    import(`./pkg/sandkasten_wasm.js${stamp}`).then(async (wasm) => {
      await wasm.default({ module_or_path: `./pkg/sandkasten_wasm_bg.wasm${stamp}` });
      this.game = new wasm.Local(options.imprint || "", options.privacy || "");
      this.readyState = 1; // OPEN
      if (this.onopen) this.onopen({});
      this.deliver();
      // The clock of the server: 30 steps a second.
      this.timer = setInterval(() => { this.game.tick(); this.deliver(); }, 1000 / 30);
    }).catch((error) => {
      console.error(error);
      this.readyState = 3; // CLOSED
      if (this.onclose) this.onclose({});
    });
  }

  send(text) {
    if (this.readyState !== 1) return;
    this.game.command(text);
    this.deliver();
  }

  close() {
    clearInterval(this.timer);
    this.readyState = 3;
  }

  deliver() {
    for (const data of this.game.poll()) {
      if (this.onmessage) this.onmessage({ data: typeof data === "string" ? data : data.buffer });
    }
  }
}

// Keeps the page on the device, so the app on the home screen starts offline.
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  const reloadOnSwitch = () => {
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  };
  // A build that waits is announced in the menu; one tap switches.
  // The worker that waits at the tap, which may be newer than the first one.
  navigator.serviceWorker.register("sw.js").then((registration) => {
    const offer = () => {
      if (!registration.waiting || !navigator.serviceWorker.controller) return;
      window.SANDKASTEN_UPDATE = () => {
        if (!registration.waiting) { location.reload(); return; }
        reloadOnSwitch();
        registration.waiting.postMessage("skip");
      };
      window.dispatchEvent(new Event("sandkasten-update"));
    };
    offer();
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker.addEventListener("statechange", () => { if (worker.state === "installed") offer(); });
    });
    // Look again when the app comes back from the background.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) registration.update().catch(() => {}); });
  }).catch((error) => console.warn(error));
}

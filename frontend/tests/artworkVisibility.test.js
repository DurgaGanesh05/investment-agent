import assert from "node:assert/strict";
import test from "node:test";
import { observeArtwork } from "../src/motion/artworkVisibility.js";

test("floating pauses offscreen or hidden and releases only its own observers on remount", t => {
  const page = new EventTarget();
  page.hidden = false;
  const observers = [];
  globalThis.document = page;
  t.after(() => { delete globalThis.document; delete globalThis.IntersectionObserver; });
  class Observer {
    constructor(callback) { this.notify = callback; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  }
  globalThis.IntersectionObserver = Observer;
  for (let i = 0; i < 2; i++) {
    const artwork = {};
    const changes = [];
    const dispose = observeArtwork(artwork, { paused: v => changes.push(v), pause: () => changes.push(true) });
    const current = observers.at(-1);
    assert.equal(current.target, artwork);
    current.notify([{ isIntersecting: true }]);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    current.notify([{ isIntersecting: false }]);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    current.notify([{ isIntersecting: true }]);
    dispose();
    assert.equal(current.target, null);
    page.dispatchEvent(new Event("visibilitychange"));
    current.notify([{ isIntersecting: true }]);
    assert.deepEqual(changes, [false, true, true, true, false, true]);
  }
});

// Rendering can pause in a background tab. The request's monotonic start never changes.
export function watchElapsed(startedAt, publish) {
  let timer;
  function sync() {
    clearTimeout(timer);
    if (document.hidden) return;
    const ms = Math.max(0, performance.now() - startedAt);
    publish(Math.floor(ms / 1000));
    timer = setTimeout(sync, 1000 - ms % 1000);
  }
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    clearTimeout(timer);
  };
}

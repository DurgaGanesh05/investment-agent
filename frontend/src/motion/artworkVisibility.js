// Keep the artwork parked until its first intersection measurement.
export function observeArtwork(artwork, tween) {
  let active = true;
  let visible = false;
  const sync = () => tween.paused(document.hidden || !visible);
  const observer = new IntersectionObserver(([entry]) => {
    if (!active) return;
    visible = entry.isIntersecting;
    sync();
  });
  observer.observe(artwork);
  document.addEventListener("visibilitychange", sync);
  return () => {
    active = false;
    observer.disconnect();
    document.removeEventListener("visibilitychange", sync);
    tween.pause();
  };
}

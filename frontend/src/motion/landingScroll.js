import LocomotiveScroll from "locomotive-scroll";

// The window stays the scroller. Locomotive drives wheel easing on GSAP's clock.
export function mountLandingScroll(root, ticker, triggers, scrollRef, Scroll = LocomotiveScroll) {
  const html = document.documentElement;
  const previousOrientation = html.getAttribute("data-scroll-orientation");
  const scroll = new Scroll({
    autoStart: false,
    lenisOptions: { lerp: 0.14, syncTouch: false },
    initCustomTicker: render => ticker.add(render),
    destroyCustomTicker: render => ticker.remove(render),
    scrollCallback: () => triggers.update()
  });
  scroll.start();
  scrollRef.current = scroll;
  root.classList.add("smooth-landing");
  const observer = new ResizeObserver(() => {
    scroll.resize();
    triggers.refresh();
  });
  observer.observe(root);
  return () => {
    observer.disconnect();
    root.classList.remove("smooth-landing");
    scrollRef.current = null;
    scroll.destroy();
    if (previousOrientation === null) html.removeAttribute("data-scroll-orientation");
    else html.setAttribute("data-scroll-orientation", previousOrientation);
  };
}

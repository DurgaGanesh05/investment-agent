import { useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { mountLandingScroll } from "./landingScroll";
import "locomotive-scroll/locomotive-scroll.css";
import { observeArtwork } from "./artworkVisibility";

gsap.registerPlugin(useGSAP, ScrollTrigger);

function useScopedMotion(setup, scrollRef) {
  const scope = useRef(null);
  useGSAP(() => {
    const media = gsap.matchMedia();
    try {
      media.add({
        enabled: "(prefers-reduced-motion: no-preference)",
        desktop: "(min-width: 48.01rem) and (hover: hover) and (pointer: fine)"
      }, ({ conditions }) => {
        if (conditions.enabled) return setup(scope.current, conditions.desktop, scrollRef);
      }, scope);
    } catch {
      // The form and content have visible defaults if motion cannot initialize.
      media.revert();
    }
    return () => media.revert();
  }, { scope, dependencies: [setup, scrollRef], revertOnUpdate: true });
  return scope;
}

function navigationEntrance(root) {
  gsap.from(root.querySelector(".wordmark"), { y: -4, opacity: .7, duration: .4, clearProps: "transform,opacity" });
}

function landingEntrance(root, desktop, scrollRef) {
  const select = gsap.utils.selector(root);
  const timeline = gsap.timeline({ defaults: { ease: "power3.out" } });
  timeline.from(select(".headline-line"), {
    yPercent: desktop ? 85 : 25, duration: desktop ? .78 : .45, stagger: .08, clearProps: "transform"
  }).from(select(".core-plate img"), {
    scale: desktop ? .94 : .98, opacity: .35, duration: desktop ? 1 : .5, clearProps: "transform,opacity"
  }, .04);
  for (const section of select(".landing-section")) {
    gsap.from(section.querySelectorAll(".capability-grid > div, li"), {
      y: desktop ? 16 : 8, opacity: .72, duration: .5, stagger: .06, clearProps: "transform,opacity",
      scrollTrigger: { trigger: section, start: "top 90%", once: true }
    });
  }
  if (!desktop) return;
  const disposeScroll = mountLandingScroll(root, gsap.ticker, ScrollTrigger, scrollRef);
  gsap.from(select(".card-optic"), {
    y: 16, opacity: .6, ease: "none",
    scrollTrigger: { trigger: root.querySelector(".capability-grid"), start: "top 85%", end: "center 50%", scrub: true }
  });
  const invitation = root.querySelector(".research-invitation");
  gsap.from(select(".invitation-light"), {
    scale: .84, opacity: .35, ease: "none",
    scrollTrigger: { trigger: invitation, start: "top bottom", end: "clamp(center 60%)", scrub: true }
  });
  const pipeline = root.querySelector(".pipeline-section");
  const steps = select(".pipeline-section li");
  gsap.to(select(".pipeline-dial"), {
    rotation: 144, ease: "none",
    scrollTrigger: { trigger: pipeline, start: "top 45%", end: "clamp(bottom 85%)", scrub: true }
  });
  for (const step of steps) {
    ScrollTrigger.create({
      trigger: step, start: "top 65%", end: "bottom 65%", toggleClass: "stage-emphasis"
    });
  }
  const plate = root.querySelector(".core-plate");
  const float = gsap.to(root.querySelector(".artwork-float"), {
    y: -4, duration: 2.2, ease: "sine.inOut", repeat: 1, yoyo: true, paused: true
  });
  const stopObserving = observeArtwork(plate, float);
  const plane = root.querySelector(".artwork-plane");
  const x = gsap.quickTo(plane, "x", { duration: .4, ease: "power2.out" });
  const y = gsap.quickTo(plane, "y", { duration: .4, ease: "power2.out" });
  const move = event => {
    const rect = plate.getBoundingClientRect();
    x(((event.clientX - rect.left) / rect.width - .5) * 8);
    y(((event.clientY - rect.top) / rect.height - .5) * 6);
  };
  const center = () => { x(0); y(0); };
  plate.addEventListener("pointermove", move);
  plate.addEventListener("pointerleave", center);
  return () => {
    disposeScroll();
    stopObserving();
    steps.forEach(step => step.classList.remove("stage-emphasis"));
    plate.removeEventListener("pointermove", move);
    plate.removeEventListener("pointerleave", center);
  };
}

export const useNavigationMotion = () => useScopedMotion(navigationEntrance);
export function useLandingMotion() {
  const scroll = useRef(null);
  const landing = useScopedMotion(landingEntrance, scroll);
  const focusSearch = () => {
    const input = landing.current.querySelector("#research-company");
    input.focus({ preventScroll: true });
    if (scroll.current) {
      scroll.current.scrollTo(input, { offset: -window.innerHeight * .4, duration: .85 });
    } else {
      input.scrollIntoView({ block: "center" });
    }
  };
  return { landing, focusSearch };
}

function dashboardEntrance(root) {
  for (const group of root.querySelectorAll(".analysis-grid, .research-conclusion")) {
    gsap.from(group.children, {
      y: 6, opacity: .86, duration: .35, stagger: .055, clearProps: "opacity,transform",
      scrollTrigger: { trigger: group, start: "top 92%", once: true }
    });
  }
  gsap.from(root.querySelectorAll(".issuer, .report-section:first-child > .report-narrative, .coverage"), {
    y: 5, opacity: .84, duration: .32, stagger: .045, ease: "power2.out", clearProps: "transform,opacity"
  });
}

export const useDashboardMotion = () => useScopedMotion(dashboardEntrance);

function loadingEntrance(root) {
  const select = gsap.utils.selector(root);
  const motion = gsap.timeline({ paused: true });
  motion.from(select(".pending-core"), {
    scale: .94, opacity: .55, duration: .85, ease: "power2.out"
  }, 0).from(select("h1 span"), {
    y: 18, opacity: .6, duration: .55, ease: "power3.out"
  }, 0).from(select(".pending-method"), {
    opacity: .72, y: 6, duration: .5
  }, .08).to(select(".pending-core img"), {
    yPercent: -1.6, repeat: -1, yoyo: true, duration: 3, ease: "sine.inOut"
  }, 0).to(select(".core-orbit"), {
    rotation: 360, repeat: -1, duration: 36, ease: "none"
  }, 0).to(select(".activity-wave i"), {
    scaleY: .32, duration: .55, ease: "sine.inOut",
    stagger: { each: .13, repeat: -1, yoyo: true }
  }, 0);
  return observeArtwork(root, motion);
}

export const useLoadingMotion = () => useScopedMotion(loadingEntrance);

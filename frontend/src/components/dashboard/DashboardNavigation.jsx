import { useEffect, useState } from "react";
import { activeSection } from "./reportPresentation";

export default function DashboardNavigation({ sections, container }) {
  const [active, setActive] = useState(sections[0].id);

  useEffect(() => {
    const targets = sections.map(({ id }) => document.getElementById(id));
    const update = () => {
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      setActive(activeSection(targets, atEnd, document.activeElement));
    };
    const observer = new ResizeObserver(update);
    observer.observe(container.current);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [sections, container]);

  const navigate = id => {
    const heading = document.getElementById(id);
    setActive(id);
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  };

  return (
    <nav aria-label="Research sections" className="report-nav">
      <label htmlFor="report-jump">In this report</label>
      <select id="report-jump" value={active} onChange={event => navigate(event.target.value)}>
        {sections.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select>
      {sections.map(({ id, title }) => (
        <button type="button" key={id} aria-current={id === active ? "location" : undefined}
          onClick={() => navigate(id)}>{title}</button>
      ))}
    </nav>
  );
}

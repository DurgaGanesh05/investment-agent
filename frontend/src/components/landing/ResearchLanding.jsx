import { pipeline } from "../research/pipeline";
import PrimaryButton from "../ui/PrimaryButton";
import { useLandingMotion } from "../../motion/useScopedMotion";

const capabilities = [
  ["Financial fundamentals", "Explore business quality, competitive advantages and financial health with sector-specific context."],
  ["AI-assisted research", "Read a company thesis alongside its risks, catalysts and contrasting bull and bear cases."],
  ["Valuation evidence", "A dedicated view for available valuation inputs and their limitations.", "View planned"],
  ["Peer comparison", "A side-by-side workspace for comparing companies in the same sector.", "View planned"],
  ["Evidence integrity", "See when financial data is partial or evidence is insufficient for a rating."]
];

export default function ResearchLanding({ children, onExample, busy }) {
  const { landing, focusSearch } = useLandingMotion();
  return (
    <div className="landing" ref={landing}>
      <section className="landing-hero" aria-labelledby="landing-title">
        <div className="hero-copy">
          <p className="section-label">Indian equity research</p>
          <h1 id="landing-title"><span className="headline-mask"><span className="headline-line">See beyond</span></span>{" "}<span className="headline-mask"><span className="headline-line">the <em>numbers.</em></span></span></h1>
          <p className="hero-intro">Explore the fundamentals, evidence and risks behind an Indian listed company.</p>
          {children}
          <div className="examples" aria-label="Example companies">
            <span>Try</span>
            {["Reliance Industries", "HDFC Bank"].map(name => (
              <button key={name} type="button" disabled={busy} onClick={() => onExample(name)}>{name}</button>
            ))}
          </div>
        </div>
        <figure className="core-plate">
          <div className="artwork-plane"><div className="artwork-float">
            <img src="/art/intelligence-core.webp" width="1024" height="820" alt="An obsidian glass sphere suspended in interlocking champagne-gold rings." />
          </div></div>
          <figcaption>Intelligence Core</figcaption>
        </figure>
      </section>
      <section className="landing-section" aria-labelledby="capabilities">
        <h2 id="capabilities">Research capabilities</h2>
        <div className="capability-grid">
          {capabilities.map(([title, description, status], index) => (
            <div key={title}>
              {index === 0 && <img src="/art/exchange.webp" alt="" width="840" height="560" loading="lazy" />}
              {(index === 1 || index === 4) && (
                <div className="card-optic" aria-hidden="true">
                  <img src="/art/research-optics.webp" width="800" height="400" loading="lazy" alt="" />
                </div>
              )}
              {status && <span className="view-status">{status}</span>}
              <h3>{title}</h3>
              <p>{description}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="landing-section pipeline-section" aria-labelledby="pipeline">
        <div className="pipeline-track">
          <div className="pipeline-visual">
            <h2 id="pipeline">The research pipeline</h2>
            <div className="pipeline-dial" aria-hidden="true"><span /></div>
          </div>
        </div>
        <ol>{pipeline.map(([title, description]) => (
          <li key={title}><h3>{title}</h3><p>{description}</p></li>
        ))}</ol>
      </section>
      <section className="research-invitation" aria-labelledby="invitation-title">
        <div className="invitation-light" aria-hidden="true" />
        <h2 id="invitation-title">Look <em>deeper.</em></h2>
        <PrimaryButton onClick={focusSearch}>
          Find a company <span aria-hidden="true">↑</span>
        </PrimaryButton>
      </section>
      <footer className="landing-footer">
        <div className="wordmark">
          <span className="brand-seal" aria-hidden="true">II</span>
          Insight Investor
        </div>
        <p>AI-assisted research for informational use only. Financial data may be incomplete or delayed. Ratings require sufficient evidence.</p>
      </footer>
    </div>
  );
}

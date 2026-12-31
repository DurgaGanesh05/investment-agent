import { useEffect, useState } from "react";
import { useLoadingMotion } from "../../motion/useScopedMotion";
import { pipeline } from "./pipeline";
import { watchElapsed } from "./waitClock";

function WaitTime({ startedAt }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => watchElapsed(startedAt, setElapsed), [startedAt]);
  const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  return (
    <p role="timer" aria-live="off" className="elapsed-time">
      <time dateTime={`PT${elapsed}S`}>{minutes}:{seconds}</time> elapsed
    </p>
  );
}

export default function ResearchLoading({ company, startedAt, onCancel }) {
  const panel = useLoadingMotion();
  return (
    <section ref={panel} className="pending-panel">
      <div className="pending-core" aria-hidden="true">
        <img src="/art/intelligence-core.webp" alt="" width="1024" height="820" />
        <div className="core-orbit" />
      </div>
      <div className="pending-copy">
        <p className="section-label">
          <span className="activity-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          Research in progress
        </p>
        <h1><span>{company}</span></h1>
        <div className="pending-actions">
          <WaitTime startedAt={startedAt} />
          <button className="secondary-button" type="button" onClick={onCancel} aria-describedby="cancel-note">
            Cancel research
          </button>
        </div>
        <p id="cancel-note">Cancelling stops your wait. Provider processing may continue and credits may still be used.</p>
        <div className="pending-method">
          <h2>Research methodology</h2>
          <p>How reports are prepared, not a live progress tracker.</p>
          <ol>
            {pipeline.map(([title]) => <li key={title}>{title}</li>)}
          </ol>
        </div>
      </div>
    </section>
  );
}

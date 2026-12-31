import { useRef, useState, useEffect, useCallback } from "react";
import SearchInput from "../components/ui/SearchInput";
import PrimaryButton from "../components/ui/PrimaryButton";
import ResearchLanding from "../components/landing/ResearchLanding";
import ResearchDashboard from "../components/dashboard/ResearchDashboard";
import api from "../services/api";
import { createResearchRequest } from "../utils/researchRequest";
import ResearchLoading from "../components/research/ResearchLoading";
import ResearchError from "../components/research/ResearchError";

const Home = () => {
  const [companyName, setCompanyName] = useState("");
  const [state, setState] = useState({ status: "idle", initial: true });
  const [request] = useState(() => createResearchRequest(api, setState));
  const comparison = useRef(null);
  const researchResult = state.result;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (companyName.trim()) comparison.current?.invalidate();
    request.submit(companyName);
  };

  const handleAnalyzeAnotherCompany = useCallback(() => {
    comparison.current?.invalidate();
    request.reset();
    setCompanyName("");
  }, [request]);

  useEffect(() => {
    window.addEventListener("insight:analyze-new", handleAnalyzeAnotherCompany);
    return () => {
      window.removeEventListener("insight:analyze-new", handleAnalyzeAnotherCompany);
      request.abort();
    };
  }, [request, handleAnalyzeAnotherCompany]);

  useEffect(() => {
    if (state.status === "idle" && state.initial) return;
    const editing = state.status === "idle" || state.status === "cancelled";
    const target = editing ? document.getElementById("research-company") : document.querySelector("#workspace h1");
    if (target && !editing) target.tabIndex = -1;
    target?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [state]);

  const researchForm = (
    <>
      <form onSubmit={handleSubmit} className="research-form">
        <label htmlFor="research-company" className="field-label">Company name</label>
        <div className="form-controls">
          <SearchInput
            id="research-company"
            value={companyName}
            onChange={(event) => setCompanyName(event.target.value)}
            placeholder="e.g. Reliance Industries or HDFC Bank"
          />
          <PrimaryButton type="submit" disabled={!companyName.trim()}>
            Analyze <span aria-hidden="true">→</span>
          </PrimaryButton>
        </div>
      </form>
    </>
  );

  let view;
  let announcement = "";
  if (state.status === "pending") {
    announcement = "Research in progress";
    view = <ResearchLoading company={state.company} startedAt={state.startedAt} onCancel={request.cancel} />;
  } else if (state.status === "error" || state.status === "cancelled") {
    if (!state.error) announcement = "Research request cancelled";
    view = (
      <section className="request-panel">
        {state.error ? <ResearchError company={state.company} error={state.error} /> : (
          <div>
            <p className="section-label">Research cancelled</p>
            <h1>Request cancelled</h1>
            <p className="text-muted">You stopped waiting for the report. Provider processing may continue.</p>
          </div>
        )}
        {researchForm}
      </section>
    );
  } else if (!researchResult) {
    view = (
      <ResearchLanding onExample={name => {
        setCompanyName(name);
        document.getElementById("research-company")?.focus();
      }}>
        {researchForm}
      </ResearchLanding>
    );
  } else {
    announcement = "Research report ready";
    view = (
      <ResearchDashboard comparison={comparison} report={researchResult} onReset={handleAnalyzeAnotherCompany}>
        {researchForm}
      </ResearchDashboard>
    );
  }

  return (
    <>
      <p className="sr-only" role="status">{announcement}</p>
      {view}
    </>
  );
};

export default Home;

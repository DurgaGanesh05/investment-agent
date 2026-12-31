import { useNavigationMotion } from "../../motion/useScopedMotion";

const Layout = ({ children, onAnalyzeNew }) => {
  const masthead = useNavigationMotion();
  const handleAnalyzeNewClick = () => {
    if (onAnalyzeNew) {
      onAnalyzeNew();
      return;
    }
    window.dispatchEvent(new CustomEvent("insight:analyze-new"));
    const companyInput = document.querySelector('input[aria-label="Company name"]');
    companyInput?.focus();
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace">Skip to research</a>
      <header ref={masthead} className="masthead">
        <div className="shell-width masthead-inner">
          <div className="wordmark">
            <span className="brand-seal" aria-hidden="true">II</span>
            Insight Investor
          </div>
          <button type="button" onClick={handleAnalyzeNewClick} className="secondary-button">
            <span aria-hidden="true">＋</span> Analyze New
          </button>
        </div>
      </header>
      <main id="workspace" tabIndex={-1} className="shell-width workspace">
        {children}
      </main>
    </div>
  );
};

export default Layout;

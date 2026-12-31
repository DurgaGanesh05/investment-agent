import { useState } from "react";
import { statements, statementView } from "./financialPresentation";

export default function FinancialStatementWorkspace({ data }) {
  const [selected, setSelected] = useState("incomeStatement");
  const view = statementView(data, selected);
  const title = statements[selected];
  return (
    <>
      <div className="statement-options" role="group" aria-label="Choose financial statement">
        {Object.entries(statements).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={selected === key}
            onClick={() => setSelected(key)}>{label}</button>
        ))}
      </div>
      {view ? (
        <>
          <div key={selected} className="statement-scroll" tabIndex={0} role="region" aria-label={title}>
            <table>
              <caption className="sr-only">{title} by annual fiscal date</caption>
              <thead><tr>
                <th scope="col">Annual · period end</th>
                {view.columns.map(({ date, basis }, index) => (
                  <th key={index} scope="col">{date}<span>{basis}</span></th>
                ))}
              </tr></thead>
              <tbody>{view.rows.map(({ label, values }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {values.map((value, index) => <td key={index}>{value ?? "Unavailable"}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="finance-note">INR cr denotes crore rupees. Per-share figures retain their original currency. Unavailable entries lack a value or verified units.</p>
          {view.omitted && <p className="finance-note">Some periods lack usable statement data or compatible metadata and are omitted.</p>}
        </>
      ) : (
        <p className="statement-empty" role="status">{title} unavailable. This report contains no usable annual observations with confirmed units for this statement.</p>
      )}
      <p className="finance-note">{typeof data.metadata.source === "string" && <>Source · {data.metadata.source}. </>}
        {data.metadata.source === "IndianAPI" && "INR currency and scale follow the exchange and provider normalization policy. "}
        Reporting bases may differ across periods.</p>
    </>
  );
}

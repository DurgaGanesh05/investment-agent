export default function ResearchError({ company, error }) {
  return (
    <div role="alert" className="request-error">
      <p className="section-label">{company}</p>
      <h1>{error.title}</h1>
      <p>{error.message}</p>
      {error.retryAfter && <p className="mt-2">Try again manually after {error.retryAfter} seconds.</p>}
      {error.candidates.length > 0 && (
        <ul className="mt-4 list-disc pl-5">
          {error.candidates.map((candidate, index) => <li key={index}>{candidate}</li>)}
        </ul>
      )}
    </div>
  );
}

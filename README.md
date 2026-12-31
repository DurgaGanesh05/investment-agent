# AI Investment Research Agent

An AI-powered web application that researches a company and produces a qualitative research report using a LangGraph workflow powered by Groq (`openai/gpt-oss-120b`). A verified financial data layer fetches and validates IndianAPI fundamentals for supported Indian equities before research analysis.

---

# Overview

The AI Investment Research Agent allows users to enter a company name and receive an AI-generated investment analysis.

The application performs qualitative research, fundamental assessment, thesis construction and a deterministic rating eligibility assessment.

The backend uses a single LangGraph analysis node, with at most one validation-correction retry. The frontend is a React + Vite UI. Verified market/financial snapshots are available from `GET /financial-data/:ticker`.

---

# Live Demo
Repository

https://github.com/DurgaGanesh05/investment-agent

Frontend

https://investment-agent-frontend.onrender.com

Backend

https://investment-agent-3uzp.onrender.com

Health Endpoint

https://investment-agent-3uzp.onrender.com/health

---

# Features

- AI-powered company research (one LangGraph analysis node with bounded validation correction)
- Rating eligibility and separate financial, external evidence and valuation coverage indicators
- Manual financial peer comparison and source-attributed governance evidence
- Overview, industry, thesis, bull/bear cases, catalysts, and concerns
- Qualitative fundamental assessment (business quality, competitive advantage, financial health)
- Verified financial data endpoint backed by IndianAPI (sole V1 financial-data provider for supported Indian equities)
- IndianAPI company-name discovery, verified direct NSE ticker lookup, and discovery-based BSE lookup; known unsupported international issuers can return `422 UNSUPPORTED_MARKET`, while unverified searches can return `404 COMPANY_NOT_FOUND`
- Responsive React frontend
- REST API backend using Express

---

# Tech Stack

## Frontend

- React
- Vite
- Axios
- Tailwind CSS

## Backend

- Node.js
- Express.js
- LangGraph
- Groq API (`openai/gpt-oss-120b`)
- IndianAPI (sole V1 financial data provider)
- Tavily (optional external web research)

---

# Project Structure

```
investment-agent/
│
├── backend/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── langgraph/
│   │   ├── middleware/
│   │   ├── prompts/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── utils/
│   │   ├── app.js
│   │   └── server.js
│   │
│   ├── package.json
│   └── .env.example
│
├── frontend/
│   ├── src/
│   ├── public/
│   └── package.json
│
└── README.md
```

---

# Setup Instructions

## 1. Clone the Repository

```bash
git clone https://github.com/DurgaGanesh05/investment-agent.git

cd investment-agent
```

---

## 2. Backend Setup

```bash
cd backend

npm install
```

Create a `.env` file inside the backend folder.

Example:

```
PORT=3000
NODE_ENV=development
GROQ_API_KEY=your_groq_api_key_here
GROQ_MODEL=openai/gpt-oss-120b
CORS_ORIGIN=http://localhost:5173
INDIANAPI_API_KEY=your_indianapi_api_key_here
TAVILY_API_KEY=your_tavily_api_key_here
TRUST_PROXY=false
FINANCIAL_CACHE_TTL_MS=3600000
```

Start the backend server:

```bash
npm run dev
```

---

## 3. Frontend Setup

```bash
cd frontend

npm install

npm run dev
```

The frontend will run at:

```
http://localhost:5173
```

---

# Environment Variables

| Variable | Description |
|----------|-------------|
| PORT | Backend server port |
| NODE_ENV | Application environment |
| GROQ_API_KEY | Groq API key |
| GROQ_MODEL | Groq model id (default `openai/gpt-oss-120b`) |
| CORS_ORIGIN | Allowed frontend origin(s) |
| INDIANAPI_API_KEY | IndianAPI key (sole V1 financial-data provider) |
| TAVILY_API_KEY | Optional Tavily API key for external web research |
| TRUST_PROXY | Express proxy-trust setting (`false`, `0`, or hop count `1`–`5`, default `false`) |
| FINANCIAL_CACHE_TTL_MS | In-memory financial cache TTL in milliseconds (default `3600000`) |

---

# API Endpoints

### GET /health

Returns `{ "status": "OK" }` when the API is running.

### POST /research

Request

```json
{
  "company": "Reliance Industries"
}
```

A successful response has the qualitative report, `ticker`, `resolution`, `financialData`, `financialMetrics`, `notice` and nullable `externalResearch`. It also includes `supplementaryFinancialData`, `valuationAssessment`, `governanceAssessment` and `ratingAssessment`. The last reports `INSUFFICIENT_EVIDENCE` with structured reasons and coverage. Both legacy fields, `recommendation` and `confidence`, are null. Current frontend validation requires an update before it can display these reports. See the [frontend requirements](backend/docs/frontend-resolution-requirements.md).

Known unsupported international issuers can return `422 UNSUPPORTED_MARKET`. Unverified searches may return `404 COMPANY_NOT_FOUND`. Research can succeed with an identity-verified `INCOMPLETE` snapshot when observations are missing and the financial integrity checks pass.

### GET /financial-data/:ticker

Resolves Indian equity names by IndianAPI discovery and verifies the issuer and listing using `/stock`. Explicit NSE symbols can use direct stock lookup; BSE identifiers currently rely on discovery, whose coverage is not guaranteed. Unverified searches may return `404 COMPANY_NOT_FOUND`; recognized unsupported international issuers may return `422 UNSUPPORTED_MARKET`. Ambiguous results require an explicit listing selection.

```json
{
  "status": "OK",
  "resolution": {
    "providerVerified": true,
    "verificationStatus": "PROVIDER_VERIFIED"
  },
  "data": {
    "company": { "name": "Reliance Industries", "ticker": "RELIANCE.NS", "exchange": "NSE", "currency": "INR" },
    "market": { "price": 100, "marketCap": null },
    "financials": {
      "revenue": 0,
      "netIncome": 0,
      "eps": 0,
      "totalAssets": 0,
      "totalLiabilities": 0,
      "cashAndEquivalents": null
    },
    "periods": { "fiscalDate": "...", "periodType": "Annual" },
    "metadata": { "source": "IndianAPI", "retrievedAt": "..." }
  }
}
```

This endpoint requires core financial completeness. It can return a verified `PARTIAL` snapshot when optional information or reporting metadata is absent. Core completeness failures return `502 FINANCIAL_DATA_INCOMPLETE` with safe missing-field details when available. Missing values are `null`, never fabricated zeros. Provider-verified snapshots are cached in process, isolated by provider configuration and exchange-qualified ticker; identity associations bind to the exact cache generation. Research context has a separate bounded freshness-aware cache. Neither cache is shared across processes.

### POST /peer-comparison

Available only in development and test. Set `NODE_ENV=production` on deployed backends. Production omits this route and returns the standard 404 for well-formed requests before financial admission or provider access.

Submit `company` and one to three explicitly selected `peers`. The response includes the verified primary identity, per-peer outcomes, observations, comparability reasons and eligible sample medians. Compare peers independently of the primary research request. See the [peer comparison contract](backend/docs/peer-comparison.md).

---

# How It Works and Architecture

The backend resolves the requested company or ticker, verifies the issuer and listing with IndianAPI, and validates the resulting financial snapshot. Deterministic metrics are calculated from compatible financial data. Tavily optionally supplies separately identified qualitative web evidence; Groq generates one structured analysis through the LangGraph `analysis_step`, with at most one validation-correction attempt. Output is validated again before final assembly. Evidence and model interpretation are distinct, and event checks are bounded rather than a guarantee of factual accuracy.

Financial snapshots and verified identity associations are process-local and configuration-bound; research context is separately cached with financial and evidence freshness limits. Research, financial data and peer comparison each use a 50-second overall consumer deadline. A disconnected or expired consumer stops waiting while independently bounded shared acquisition may continue for other consumers. Provider-specific timeouts can occur earlier. The frontend transport is configured for 60 seconds.

IndianAPI is the sole financial provider. Direct qualified NSE lookup is verified against the provider's returned exchange code; company names and BSE identifiers use discovery, which can be incomplete. Provider currency, scale, reporting-basis and quote-timestamp limitations are detailed in `backend/docs/financial-coverage-inventory.md`. The financial metric units are documented in `backend/docs/financial-metric-units.md`.

See the [rating methodology](backend/docs/rating-assessment.md) and [backend closure register](backend/docs/stage7-issue-reconciliation.md#v1-f1-current-dispositions) for final eligibility, error handling and acceptance requirements.

# Testing and Runtime

The backend is currently verified on Node.js **24.17.0**; its declared supported range is `>=24.17.0 <25`. Compatibility with other Node releases has not been established. From `backend`, `npm test` starts the test suite in a minimal environment, disables dotenv loading, sets `SKIP_LIVE_TESTS=1`, and preloads the existing offline network guard. The guard allows controlled loopback and blocks external fetch/socket destinations within its documented scope. Some sandboxes require explicit loopback permission. The guard is not a general operating-system network sandbox; child processes must inherit the preload.

Live smoke tests are separate, consume provider quota, and require explicit authorization and `RUN_LIVE_TESTS=1`; never enable them for ordinary tests. With authorization, the existing `test:live:indianapi`, `test:live:groq`, and `test:live` scripts provide the bounded smoke commands. Invalid or ambiguous arguments fail before provider calls. Do not run live tests without authorization.

---

# Deployment

Frontend

Render Static Site

Backend

Render Web Service

Both applications are deployed independently and communicate through REST APIs.

---


# AI Model

Provider: Groq

Model: openai/gpt-oss-120b

The model is used to perform:
- Company research
- Investment analysis
- Qualitative interpretation of the available evidence

---


# Example Inputs

Use a supported Indian company name such as `Reliance Industries` or an explicitly NSE-qualified ticker such as `HDFCBANK.NS`. Search availability is provider-dependent. Historical examples of non-Indian equities do not describe the current supported market.

---

# AI-Assisted Development

This project was developed with the assistance of Large Language Models (LLMs) for brainstorming, debugging, code generation, workflow design, and documentation.

Tools used:

- ChatGPT (OpenAI)
- Groq API Documentation
- LangGraph Documentation

All architecture decisions, implementation, debugging, deployment, and testing were performed by me.

---

# What I Would Improve With More Time

- Historical V0 note: originally prototyped with FMP before migrating to IndianAPI-only V1.
- Present the existing manual peer comparison in the frontend.
- Add charts and financial visualizations.
- Store previous analyses in a database.
- Add user authentication.
- Containerize the application using Docker.
- Explore durable, cross-process caching if required.
- Stream AI responses for improved user experience.

---

# Author

**Seeram Venkata Durga Ganesh**

GitHub: https://github.com/DurgaGanesh05

---

# License

This project is provided for educational purposes as part of an AI engineering assignment.

## Optional Cloudflare correction accounting (disabled)

Cloudflare is eligible only for the graph's single full-report validation correction when the first local Groq correction reservation is refused before any correction dispatch. There is no initial-generation fallback or inference retry. Keep `CLOUDFLARE_CORRECTION_MODE=disabled` pending separate infrastructure, verification and activation approvals.

### Deployment prerequisites

- Use Workers Free with exclusive AI allocation ownership, one logical deployment and one authoritative D1 database shared by all replacement processes. Other applications and direct account use are invisible to the ledger. The 6,000-Neuron ceiling is an application control. Cloudflare enforces the account allocation.
- After separate approval, provision D1 and apply `backend/migrations/001_cloudflare_neurons.sql` once. The migration creates **no balance**. Never seed it in startup code, automatic redeploys or migrations. Keep database identity and provisioning history under operator control. Do not allow account or database changes while work is outstanding.
- Under maintenance with all producers stopped, verify exclusive ownership, no unresolved earlier operations and either an authorized opening allowance or a verified clean reset at 00:00 UTC. A separately authorized operator must insert one opening record. Use op `opening-v1`, state `opening`, reserved 0, day and closed_day equal to the verified UTC day (integer Unix seconds divided by 86400, floored), and amount equal to 6000 minus the authorized available application allowance. Only a verified full opening permits amount 0. Bind the opening to the intended day and verify the stored row before enabling traffic.
- Use the settings listed in `backend/.env.example` with a separate restricted D1 write credential and a separate inference credential. The only recognized opt-in mode is `exclusive-single-instance`. Never log tokens, SQL responses, financial data or prompts. Verify actual D1 REST behavior, account permissions, project quotas and deployed latency before any activation.

### Admission and recovery

D1 must acknowledge the exact new operation via a single conditional write before inference. Each reservation has a random UUID. The only stored fields are operation ID, UTC opening and closing days, reservation, accounting state and charge. Active same-process operations remain counted. Unknown pending work, including another process's in-flight work, blocks new admission. Time alone never releases a hold. Rollover preserves unresolved exposure and counts cross-day settlement on the closing day too. Duplicate IDs never authorize replay.

A cancelled or failed write can commit. Never resubmit inference to resolve an accounting error. For a pending or uncertain row, disable fallback and drain all producers. With separately authorized operator access, inspect the original database and operation ID. Verify the admission day, reservation, last committed state and independent evidence of non-dispatch or exact billing. Release only a proven undispatched operation. Record verified consumption against the original ID and day, preserving higher credible exposure and cross-day accounting. Require a conditional state transition, review its returned row and recheck the ledger before resuming. An unresolved conflict or unavailable evidence requires continued refusal and operator escalation. Never clear a lockout by aging, deleting records, recreating the database, changing its ID, or treating stale analytics as billing proof. If state is missing or rolled back, restore and reconcile trusted history before resuming. No automatic recovery tool is provided.

Documented daily exhaustion (3036) closes the affected day. Temporary capacity (3040) keeps a conservative charge without closing the day. Other ambiguous failures can leave accounting uncertain. The ledger preserves operation history for deduplication. Monitor storage and rows read as history grows. No automatic pruning is enabled.

Cloudflare attempts allow 12–15 seconds depending on remaining deadlines. Each D1 round trip is bounded separately at 1.5 seconds, with 500 ms reserved for finalization. These are engineering budgets pending live measurements. Render cold starts can consume frontend time before the handler starts. Process shutdown can interrupt pending inference, and the application's separate process-local admission counters reset on restart. The durable hold contains billing uncertainty but cannot prevent upstream processing or recover lost provider responses.

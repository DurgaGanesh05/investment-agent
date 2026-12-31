# Offline peer comparison verification

Ordinary Vite builds omit the peer navigation and workspace. The verification build requires the exact Vite mode and loopback API origin below. Its page must also run on localhost or 127.0.0.1. There is no user preference or query parameter to activate it.

This is a frontend visibility restriction. The existing backend POST /peer-comparison remains independently accessible wherever deployed. An admitted comparison consumes four shared financial units even after cancellation. Provider work may continue.

From the frontend directory, with the existing dependencies and an external Playwright installation available, run the following commands. Use an unused temporary output directory. Do not serve or deploy the verification bundle.

```sh
node --test tests/*.test.js
npm run build
peer_output=$(mktemp -d)
VITE_API_URL=http://127.0.0.1:49731 npm run build -- --mode offline-peers --outDir "$peer_output"
node tests/peerBrowser.mjs "$peer_output"
```

If needed, set PLAYWRIGHT_MODULE to the absolute path of an existing Playwright index.mjs and CHROME_PATH to the local Chrome executable. The browser harness intercepts every request, serves both builds from disk, supplies offline responses and blocks unexpected requests. No backend or API server is needed. Screenshots go to artifacts/stage-8-7-3b at the repository root.

All examples are synthetic. The fixtures use the backend's pure comparison service. The verified examples supply synthetic statement metadata to demonstrate the display rules. The unknown-basis variant mirrors missing adapter fields. Neither demonstrates live comparability or provider capacity.

Only verified balance-sheet comparisons with normalized INR evidence can be displayed. Income metrics lack independent annual-duration evidence and margins also lack revenue-definition continuity. P/E is excluded. Excluded observations and withheld benchmarks are never presented numerically. The server is responsible for financial calculations.

import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import {
  searchIndianApiListings,
  selectIndianApiListing,
  verifyIndianApiListing
} from "../src/services/providers/indianApiDiscoveryProvider.js";

const buildRelianceSearchResults = () => [
  {
    id: "S0003018",
    commonName: "Reliance Industries",
    mgIndustry: null,
    mgSector: null,
    stockType: "Equity",
    exchangeCodeBse: "500325",
    exchangeCodeNsi: "RELIANCE",
    bseRic: "RELI.BO",
    nseRic: "RELI.NS"
  },
  {
    id: "S0003264",
    commonName: "Reliance Power",
    mgIndustry: null,
    mgSector: null,
    stockType: "Equity",
    exchangeCodeBse: "532939",
    exchangeCodeNsi: "RPOWER",
    bseRic: "RPOL.BO",
    nseRic: "RPOL.NS"
  },
  {
    id: "S0003245",
    commonName: "Reliance Infrastructure",
    mgIndustry: null,
    mgSector: null,
    stockType: "Equity",
    exchangeCodeBse: "500390",
    exchangeCodeNsi: "RELINFRA",
    bseRic: "RLIN.BO",
    nseRic: "RLIN.NS"
  }
];

const buildHdfcSearchResults = () => [
  {
    id: "INE040A01034",
    commonName: "HDFC Bank",
    mgIndustry: "Banks",
    mgSector: null,
    stockType: "Stock",
    exchangeCodeBse: "500180",
    exchangeCodeNsi: "HDFCBANK",
    bseRic: "500180.BO",
    nseRic: "HDFCBANK.NS"
  },
  {
    id: "INF179KC1973",
    commonName: "HDFC BSE SENSEX ETF",
    mgIndustry: null,
    mgSector: null,
    stockType: "Stock",
    exchangeCodeBse: "539517",
    exchangeCodeNsi: "HDFCSENSEX",
    bseRic: "539517.BO",
    nseRic: "HDFCSENSEX.NS"
  }
];

test("1 & 8 & 13. Reliance exact company-name selection, unverified pre-/stock status, and opaque id not treated as ISIN", async () => {
  const candidates = await searchIndianApiListings("Reliance Industries", {
    fetchEndpoint: async () => buildRelianceSearchResults()
  });

  const selected = selectIndianApiListing(candidates, "Reliance Industries", "name");
  assert.ok(selected);
  assert.equal(selected.commonName, "Reliance Industries");
  assert.equal(selected.ticker, null);
  assert.equal(selected.nseTicker, "RELIANCE.NS");
  assert.equal(selected.bseTicker, "500325.BO");
  assert.equal(selected.providerVerified, false);
  assert.equal(selected.id, "S0003018");
  assert.equal(selected.isin, null);
  assert.equal(selected.securityType, null);

  // Exact name with legal suffix and exact Reliance Power still work
  assert.equal(selectIndianApiListing(candidates, "Reliance Industries Limited", "name")?.commonName, "Reliance Industries");
  assert.equal(selectIndianApiListing(candidates, "Reliance Power", "name")?.commonName, "Reliance Power");
});

test("2. Reliance and HDFC short names throw 409 AMBIGUOUS_COMPANY when multiple distinct candidates match", async () => {
  const relianceCandidates = await searchIndianApiListings("Reliance", {
    fetchEndpoint: async () => buildRelianceSearchResults()
  });
  await assert.rejects(
    async () => selectIndianApiListing(relianceCandidates, "Reliance", "name"),
    (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY" && err.candidates.length === 3
  );

  const hdfcCandidates = await searchIndianApiListings("HDFC", {
    fetchEndpoint: async () => buildHdfcSearchResults()
  });
  await assert.rejects(
    async () => selectIndianApiListing(hdfcCandidates, "HDFC", "name"),
    (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY" && err.candidates.length === 2
  );

  // Single non-exact substring match or generic word must return null (not select by substring)
  assert.equal(selectIndianApiListing([relianceCandidates[0]], "Reliance", "name"), null);
  assert.equal(selectIndianApiListing(hdfcCandidates, "Bank", "name"), null);
});

test("3 & 13. HDFC exact company-name selection does not treat /industry_search id as ISIN or stockType as securityType", async () => {
  const candidates = await searchIndianApiListings("HDFC Bank", {
    fetchEndpoint: async () => buildHdfcSearchResults()
  });

  const selected = selectIndianApiListing(candidates, "HDFC Bank", "name");
  assert.ok(selected);
  assert.equal(selected.commonName, "HDFC Bank");
  assert.equal(selected.ticker, null);
  assert.equal(selected.providerVerified, false);
  assert.equal(selected.isin, null);
  assert.equal(selected.securityType, null);
});

test("4 & 5 & 6 & 7. Exact NSE/BSE ticker selection, wrong exchange-symbol rejection, and Reuters RIC ignored", async () => {
  const relianceCandidates = await searchIndianApiListings("Reliance", {
    fetchEndpoint: async () => buildRelianceSearchResults()
  });
  const hdfcCandidates = await searchIndianApiListings("HDFC", {
    fetchEndpoint: async () => buildHdfcSearchResults()
  });

  // 4. Exact NSE
  assert.equal(selectIndianApiListing(relianceCandidates, "RELIANCE.NS", "symbol")?.ticker, "RELIANCE.NS");
  assert.equal(selectIndianApiListing(hdfcCandidates, "HDFCBANK.NS", "symbol")?.ticker, "HDFCBANK.NS");

  // 5. Exact BSE
  assert.equal(selectIndianApiListing(relianceCandidates, "500325.BO", "symbol")?.ticker, "500325.BO");
  assert.equal(selectIndianApiListing(hdfcCandidates, "500180.BO", "symbol")?.ticker, "500180.BO");

  // 6. Wrong exchange suffix
  assert.equal(selectIndianApiListing(relianceCandidates, "RELIANCE.BO", "symbol"), null);
  assert.equal(selectIndianApiListing(relianceCandidates, "500325.NS", "symbol"), null);

  // 7. Reuters RICs (RELI.NS / RELI.BO) must NOT match exchange tickers
  assert.equal(selectIndianApiListing(relianceCandidates, "RELI.NS", "symbol"), null);
  assert.equal(selectIndianApiListing(relianceCandidates, "RELI.BO", "symbol"), null);
});

test("9 & 10 & 11. /stock verification rejects name mismatch, NSE mismatch, and BSE mismatch", async () => {
  const candidate = { commonName: "HDFC Bank", matchProvenance: ["/industry_search"] };

  // 9. Name mismatch
  await assert.rejects(
    () =>
      verifyIndianApiListing(candidate, "HDFCBANK.NS", {
        fetchEndpoint: async () => ({
          companyName: "HDFC Life Insurance Company",
          companyProfile: { exchangeCodeNse: "HDFCBANK", exchangeCodeBse: "500180" }
        })
      }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  // 10. NSE symbol mismatch
  await assert.rejects(
    () =>
      verifyIndianApiListing(candidate, "HDFCBANK.NS", {
        fetchEndpoint: async () => ({
          companyName: "HDFC Bank",
          companyProfile: { exchangeCodeNse: "RELIANCE", exchangeCodeBse: "500180" }
        })
      }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  // 11. BSE symbol mismatch
  await assert.rejects(
    () =>
      verifyIndianApiListing(candidate, "500180.BO", {
        fetchEndpoint: async () => ({
          companyName: "HDFC Bank",
          companyProfile: { exchangeCodeNse: "HDFCBANK", exchangeCodeBse: "500325" }
        })
      }),
    (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );
});

test("12 & 14. Name-only verification does not require or fabricate an exchange and preserves available NSE/BSE/ISIN fields", async () => {
  const candidates = await searchIndianApiListings("Reliance Industries", {
    fetchEndpoint: async () => buildRelianceSearchResults()
  });
  const selected = selectIndianApiListing(candidates, "Reliance Industries", "name");

  // Name-only verification succeeds even when /stock returns no exchange codes
  const nameOnlyNoExchange = await verifyIndianApiListing(selected, null, {
    fetchEndpoint: async () => ({
      companyName: "Reliance Industries",
      companyProfile: {}
    })
  });
  assert.equal(nameOnlyNoExchange.providerVerified, true);
  assert.equal(nameOnlyNoExchange.canonicalName, "Reliance Industries");
  assert.equal(nameOnlyNoExchange.ticker, null);
  assert.equal(nameOnlyNoExchange.exchangeCodeNse, null);
  assert.equal(nameOnlyNoExchange.exchangeCodeBse, null);
  assert.equal(nameOnlyNoExchange.isin, null);
  assert.equal(nameOnlyNoExchange.currency, null);
  assert.equal(nameOnlyNoExchange.exchange, null);
  assert.equal(nameOnlyNoExchange.exchangeMic, null);
  assert.equal(nameOnlyNoExchange.securityType, null);

  // Name-only verification preserves NSE/BSE/ISIN separately without fabricating .NS/.BO on ticker
  const nameOnlyWithCodes = await verifyIndianApiListing(selected, null, {
    fetchEndpoint: async () => ({
      companyName: "Reliance Industries",
      companyProfile: {
        isInId: "INE002A01018",
        exchangeCodeNse: "RELIANCE",
        exchangeCodeBse: "500325"
      }
    })
  });
  assert.equal(nameOnlyWithCodes.providerVerified, true);
  assert.equal(nameOnlyWithCodes.ticker, null);
  assert.equal(nameOnlyWithCodes.exchangeCodeNse, "RELIANCE");
  assert.equal(nameOnlyWithCodes.exchangeCodeBse, "500325");
  assert.equal(nameOnlyWithCodes.isin, "INE002A01018");
  assert.deepEqual(nameOnlyWithCodes.matchProvenance, ["/industry_search", "/stock"]);
});

test("15. Bare-ticker selection and verification preserve bare symbol without converting to .NS or .BO", async () => {
  const relianceCandidates = await searchIndianApiListings("Reliance", {
    fetchEndpoint: async () => buildRelianceSearchResults()
  });

  // Exact bare NSE ticker
  const bareNse = selectIndianApiListing(relianceCandidates, "RELIANCE", "symbol");
  assert.equal(bareNse?.ticker, "RELIANCE");
  const verifiedBareNse = await verifyIndianApiListing(bareNse, "RELIANCE", {
    fetchEndpoint: async () => ({
      companyName: "Reliance Industries",
      companyProfile: { exchangeCodeNse: "RELIANCE", exchangeCodeBse: "500325", isInId: "INE002A01018" }
    })
  });
  assert.equal(verifiedBareNse.ticker, "RELIANCE");
  assert.equal(verifiedBareNse.providerVerified, true);

  // Exact bare BSE ticker
  const bareBse = selectIndianApiListing(relianceCandidates, "500325", "symbol");
  assert.equal(bareBse?.ticker, "500325");
  const verifiedBareBse = await verifyIndianApiListing(bareBse, "500325", {
    fetchEndpoint: async () => ({
      companyName: "Reliance Industries",
      companyProfile: { exchangeCodeNse: "RELIANCE", exchangeCodeBse: "500325" }
    })
  });
  assert.equal(verifiedBareBse.ticker, "500325");
  assert.equal(verifiedBareBse.providerVerified, true);

  // Bare ticker matching multiple candidates throws 409 AMBIGUOUS_COMPANY
  const duplicateBare = [
    ...relianceCandidates,
    { ...relianceCandidates[1], exchangeCodeNsi: "RELIANCE" }
  ];
  await assert.rejects(
    async () => selectIndianApiListing(duplicateBare, "RELIANCE", "symbol"),
    (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY"
  );

  // Unknown bare ticker returns null
  assert.equal(selectIndianApiListing(relianceCandidates, "UNKNOWN99", "symbol"), null);
});

test("16. Empty array, malformed responses, and API-level error propagation behave cleanly", async () => {
  const empty = await searchIndianApiListings("NonExistent", {
    fetchEndpoint: async () => []
  });
  assert.deepEqual(empty, []);

  await assert.rejects(
    () => searchIndianApiListings("Reliance", { fetchEndpoint: async () => ({ unexpected: true }) }),
    (err) => err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
  );

  await assert.rejects(
    () =>
      verifyIndianApiListing(
        { commonName: "HDFC Bank" },
        "HDFCBANK.NS",
        { fetchEndpoint: async () => ["not-an-object"] }
      ),
    (err) => err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
  );

  await assert.rejects(
    () =>
      searchIndianApiListings("Reliance", {
        fetchEndpoint: async () => {
          throw new AppError("IndianAPI rate limit exceeded.", 429, "RATE_LIMIT_EXCEEDED");
        }
      }),
    (err) => err.statusCode === 429 && err.code === "RATE_LIMIT_EXCEEDED"
  );
});

test("F-22R discovery extraction distinguishes supported candidates from empty, nameless and malformed results", async () => {
  const empty = await searchIndianApiListings("HDFCBANK", { fetchEndpoint: async () => [] });
  assert.deepEqual(empty, []);
  const noName = await searchIndianApiListings("HDFCBANK", { fetchEndpoint: async () => [
    { exchangeCodeNsi: "HDFCBANK", exchangeCodeBse: "500180" },
    { commonName: "  ", exchangeCodeNsi: "HDFCBANK" }
  ] });
  assert.deepEqual(noName, []);
  const valid = await searchIndianApiListings("HDFCBANK", { fetchEndpoint: async () => [
    { commonName: "HDFC Bank", exchangeCodeNsi: "HDFCBANK", exchangeCodeBse: "500180" }
  ] });
  assert.equal(valid.length, 1);
  assert.equal(selectIndianApiListing(valid, "HDFCBANK.NS", "symbol").ticker, "HDFCBANK.NS");
  await assert.rejects(searchIndianApiListings("HDFCBANK", { fetchEndpoint: async () => ({ results: [] }) }), { code: "MALFORMED_PROVIDER_RESPONSE" });
  await assert.rejects(searchIndianApiListings("HDFCBANK", { fetchEndpoint: async () => [null] }), { code: "MALFORMED_PROVIDER_RESPONSE" });
});

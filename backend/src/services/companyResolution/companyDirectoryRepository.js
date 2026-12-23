import { validateCompanyDirectory } from "../../schemas/companyDirectorySchemas.js";
import { COMPANY_DIRECTORY_FIXTURE } from "../../data/companyDirectoryFixture.js";
import { normalizeCompanyName } from "./companyNameNormalizer.js";

const directory = validateCompanyDirectory(COMPANY_DIRECTORY_FIXTURE);

const addIndexEntry = (index, key, entry) => {
  const entries = index.get(key) ?? [];
  entries.push(entry);
  index.set(key, entries);
};

const KEY_PRIORITY = new Map([
  ["token", 0],
  ["word-token", 1],
  ["compact", 2],
  ["word-compact", 3],
  ["legal-suffix-token", 4],
  ["legal-suffix-word-token", 5],
  ["legal-suffix-compact", 6],
  ["legal-suffix-word-compact", 7],
  ["ticker", 0]
]);

const entryPriority = (entry) => [
  entry.lookupPriority ?? 99,
  KEY_PRIORITY.get(entry.keyKind) ?? 99,
  entry.sourceKind === "canonical-name" ? 1 : 0
];

const isHigherPriority = (candidate, current) => {
  const candidatePriority = entryPriority(candidate);
  const currentPriority = entryPriority(current);
  return candidatePriority.some((value, index) => value < currentPriority[index] &&
    candidatePriority.slice(0, index).every((prefix, prefixIndex) => prefix === currentPriority[prefixIndex]));
};

const buildRepository = (sourceDirectory) => {
  const nameIndex = new Map();
  const tickerIndex = new Map();
  const recordsByCompanyId = new Map();

  for (const record of sourceDirectory.records) {
    recordsByCompanyId.set(record.companyId, record);

    for (const listing of record.listings) {
      const entry = { record, listing };
      addIndexEntry(tickerIndex, listing.ticker.toUpperCase(), entry);

      const names = [
        {
          value: record.canonicalName,
          sourceKind: "canonical-name",
          provenance: record.provenance
        },
        ...record.aliases.map((alias) => ({
          value: alias.name,
          sourceKind: "verified-alias",
          provenance: alias.provenance
        })),
        ...listing.aliases.map((alias) => ({
          value: alias.name,
          sourceKind: "listing-alias",
          provenance: alias.provenance
        }))
      ];

      for (const name of names) {
        entry.nameValues = entry.nameValues ?? [];
        entry.nameValues.push({
          value: name.value,
          sourceKind: name.sourceKind,
          provenance: name.provenance
        });
      }
    }
  }

  return { sourceDirectory, nameIndex, tickerIndex, recordsByCompanyId };
};

const uniqueEntries = (entries) => {
  const byListing = new Map();
  for (const entry of entries) {
    const identity = `${entry.record.companyId}\u0000${entry.listing.listingId}`;
    if (!byListing.has(identity) || isHigherPriority(entry, byListing.get(identity))) {
      byListing.set(identity, entry);
    }
  }
  return [...byListing.values()];
};

const candidateSummary = ({ record, listing }) => ({
  companyId: record.companyId,
  listingId: listing.listingId,
  canonicalName: record.canonicalName,
  ticker: listing.ticker,
  exchange: listing.exchange,
  exchangeMic: listing.exchangeMic,
  shareClass: listing.shareClass,
  active: record.active && listing.active
});

const resolveEntries = (entries, matchedKey) => {
  const candidates = uniqueEntries(entries);
  const activeCandidates = candidates.filter((entry) => entry.record.active && entry.listing.active);

  if (!activeCandidates.length) {
    return {
      status: "DELISTED",
      matchedKey,
      matchedKeys: Array.isArray(matchedKey) ? matchedKey : [matchedKey],
      candidates: candidates.map(candidateSummary)
    };
  }

  if (activeCandidates.length !== 1) {
    return {
      status: "AMBIGUOUS",
      matchedKey,
      matchedKeys: Array.isArray(matchedKey) ? matchedKey : [matchedKey],
      candidates: activeCandidates.map(candidateSummary)
    };
  }

  return {
    status: "MATCH",
    matchedKey,
    matchedKeys: Array.isArray(matchedKey) ? matchedKey : [matchedKey],
    candidate: activeCandidates[0]
  };
};

const buildNameIndex = (repository, normalize) => {
  for (const entry of repository.tickerIndex.values()) {
    for (const tickerEntry of entry) {
      for (const name of tickerEntry.nameValues) {
        const normalized = normalize(name.value);
        for (const key of normalized.keys) {
          addIndexEntry(repository.nameIndex, key.value, {
            ...tickerEntry,
            sourceKind: name.sourceKind,
            provenance: name.provenance,
            keyKind: key.kind,
            keyValue: key.value
          });
        }
      }
    }
  }
};

export const createCompanyDirectoryRepository = (sourceDirectory = directory, normalize = normalizeCompanyName) => {
  const repository = buildRepository(validateCompanyDirectory(sourceDirectory));
  buildNameIndex(repository, normalize);
  return repository;
};

export const companyDirectoryRepository = createCompanyDirectoryRepository();

export const getDirectoryVersion = () => directory.directoryVersion;

export const getDirectoryCollisionKeys = (normalize) => {
  const repository = createCompanyDirectoryRepository(directory, normalize ?? normalizeCompanyName);
  return getDirectoryCollisionKeysForRepository(repository);
};

export const getDirectoryCollisionKeysForRepository = (repository) => {
  const collisions = [];

  for (const [key, entries] of repository.nameIndex.entries()) {
    const companyIds = new Set(entries.map((entry) => entry.record.companyId));
    const listingIds = new Set(
      entries.map((entry) => `${entry.record.companyId}\u0000${entry.listing.listingId}`)
    );
    if (companyIds.size > 1 || listingIds.size > 1) {
      collisions.push(key);
    }
  }

  return collisions.sort();
};

export const lookupCompanyName = (normalizedName, normalize = null) => {
  return lookupCompanyNameInRepository(companyDirectoryRepository, normalizedName, normalize);
};

export const lookupCompanyNameInRepository = (repository, normalizedName, normalize = null) => {
  if (!repository.nameIndex.size && normalize) buildNameIndex(repository, normalize);

  const entries = [];
  const matchedKeys = [];
  for (const [lookupPriority, key] of normalizedName.keys.entries()) {
    const keyEntries = repository.nameIndex.get(key.value);
    if (keyEntries?.length) {
      entries.push(...keyEntries.map((entry) => ({ ...entry, lookupPriority })));
      matchedKeys.push(key);
    }
  }

  if (entries.length) return resolveEntries(entries, matchedKeys);
  return { status: "NOT_FOUND" };
};

export const lookupTicker = (ticker) => {
  return lookupTickerInRepository(companyDirectoryRepository, ticker);
};

export const lookupTickerInRepository = (repository, ticker) => {
  const normalizedTicker = ticker.toUpperCase();
  const entries = (repository.tickerIndex.get(normalizedTicker) ?? []).map((entry) => ({
    ...entry,
    sourceKind: "direct-ticker",
    keyKind: "ticker",
    keyValue: normalizedTicker,
    provenance: [...new Set([
      ...entry.record.provenance,
      ...entry.listing.provenance
    ])]
  }));
  if (!entries.length) return { status: "NOT_FOUND" };
  return resolveEntries(entries, [{ kind: "ticker", value: normalizedTicker }]);
};

export const getDirectoryRecord = (companyId) =>
  companyDirectoryRepository.recordsByCompanyId.get(companyId) ?? null;

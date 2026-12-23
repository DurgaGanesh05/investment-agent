import { z } from 'zod';
import { AppError } from '../utils/appError.js';
import { createRequestDeadline, RESEARCH_REQUEST_TIMEOUT_MS, waitForSignal } from '../utils/requestDeadline.js';
import { resolveWithFinancialReuse } from '../services/companyResolution/verifiedResolutionReuse.js';
import { getFinancialData, rememberVerifiedIdentity, verifiedIdentityKey, assertResearchFinancialReadiness } from '../services/financialDataService.js';
import { verifyCompanyNameIdentity } from '../services/companyResolution/companyNameNormalizer.js';
import { comparePeers, describePeer } from '../services/peerComparisonService.js';
import { publicCompanyCandidates } from '../middleware/errorHandler.js';

const companyInput = z.string().trim().min(1).max(100).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u);
const requestSchema = z.object({company:companyInput, peers:z.array(companyInput).min(1).max(3)}).strict();
const identityError = () => new AppError('Could not verify listing.', 502, 'PROVIDER_IDENTITY_MISMATCH');
const failed = (input, reason) => ({input, status:'EXCLUDED', identity:null, reason});
const peerErrorCodes = new Set(['COMPANY_NOT_FOUND','PROVIDER_IDENTITY_MISMATCH','PROVIDER_IDENTITY_UNVERIFIED',
  'FINANCIAL_DATA_INCOMPLETE','FINANCIAL_PROVIDER_TIMEOUT','RATE_LIMIT_EXCEEDED','UNSUPPORTED_MARKET','INVALID_COMPANY_INPUT']);

export const createPeerComparisonHandler = ({resolve = resolveWithFinancialReuse, getData = getFinancialData,
  remember = rememberVerifiedIdentity, timeoutMs = RESEARCH_REQUEST_TIMEOUT_MS} = {}) => async (req, res, next) => {
  const deadline = createRequestDeadline(timeoutMs);
  const onClose = () => { if (!res.writableFinished) deadline.disconnect(); };
  res.on('close', onClose);
  try {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError('Expected a company and one to three peers.', 400, 'INVALID_INPUT');
    const { company, peers:inputs } = parsed.data;
    const configuration = verifiedIdentityKey(company);
    const selected = [];
    const keys = new Map();
    const acquire = async input => {
      deadline.assertActive();
      const match = await waitForSignal(resolve(input), deadline.signal);
      deadline.assertActive();
      const {resolution, identityKey, verifiedStock, financialSnapshot} = match;
      if (!(resolution?.verified || resolution?.providerVerified) || !resolution.ticker) throw identityError();
      const sameIssuer = (id, name, isin) => (isin && id.isin === isin) || verifyCompanyNameIdentity(id.name, name);
      const duplicate = (name, isin) => selected.findIndex(id => id.ticker === resolution.ticker || sameIssuer(id, name, isin));
      const rejectDuplicate = index => failed(input, index === 0 ? 'SELF_COMPARISON' : 'DUPLICATE_PEER');
      let index = duplicate(resolution.canonicalName, resolution.isin);
      if (index >= 0) return rejectDuplicate(index);
      const data = financialSnapshot ?? await waitForSignal(getData(resolution.ticker, {
        expectedIdentity:resolution, ...(verifiedStock ? {verifiedStock} : {})
      }), deadline.signal);
      deadline.assertActive();
      if (identityKey && identityKey !== verifiedIdentityKey(input)) throw identityError();
      const id = data.metadata?.providerIdentity;
      if (id?.verified !== true || id.provider !== 'IndianAPI' || data.metadata.source !== id.provider ||
          id.ticker !== resolution.ticker || data.company?.ticker !== id.ticker ||
          !verifyCompanyNameIdentity(id.companyName, data.company.name) ||
          !verifyCompanyNameIdentity(id.companyName, resolution.canonicalName) ||
          (resolution.isin && data.company.isin && resolution.isin !== data.company.isin)) throw identityError();
      assertResearchFinancialReadiness(data);
      index = duplicate(data.company.name, data.company.isin);
      if (index >= 0) return rejectDuplicate(index);
      remember(input, identityKey, resolution, data);
      const result = describePeer(data);
      selected.push(result.identity);
      return {input, status:'AVAILABLE', ...result};
    };
    keys.set(company, 'SELF_COMPARISON');
    const primary = await acquire(company);
    const peers = [];
    for (const input of inputs) {
      deadline.assertActive();
      if (keys.has(input)) { peers.push(failed(input, keys.get(input))); continue; }
      keys.set(input, 'DUPLICATE_PEER');
      try { peers.push(await acquire(input)); }
      catch (error) {
        deadline.assertActive();
        if (error.code === 'AMBIGUOUS_COMPANY') {
          peers.push({...failed(input, error.code), status:'AMBIGUOUS', candidates:publicCompanyCandidates(error.candidates ?? [])});
        } else peers.push(failed(input, peerErrorCodes.has(error.code) ? error.code : 'PEER_UNAVAILABLE'));
      }
    }
    if (configuration !== verifiedIdentityKey(company)) throw identityError();
    const comparison = comparePeers(primary, peers);
    deadline.assertActive();
    return res.status(200).json(comparison);
  } catch (error) {
    if (error.code !== 'CLIENT_DISCONNECTED' && !res.destroyed) return next(error);
  } finally {
    res.removeListener('close', onClose);
    deadline.dispose();
  }
};

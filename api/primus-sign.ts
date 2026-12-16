import { PrimusZKTLS } from '@primuslabs/zktls-js-sdk';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface ApiRequest extends IncomingMessage {
  body?: unknown;
}

interface ApiResponse extends ServerResponse {
  status(code: number): ApiResponse;
  json(payload: unknown): void;
}

interface ParsedAttRequest {
  appId?: unknown;
  attTemplateID?: unknown;
  userAddress?: unknown;
  timestamp?: unknown;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const MAX_BODY_BYTES = 16_384;
const MAX_TIMESTAMP_DRIFT_MS = 5 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_IP_REQUESTS_PER_WINDOW = 10;
const MAX_WALLET_REQUESTS_PER_WINDOW = 6;

type RateEntry = { count: number; resetAt: number };
const ipRateLimits = new Map<string, RateEntry>();
const walletRateLimits = new Map<string, RateEntry>();

function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

function checkRateLimit(
  store: Map<string, RateEntry>,
  key: string,
  maxRequests: number,
  now: number
): boolean {
  if (store.size > 1000) {
    for (const [k, entry] of store.entries()) {
      if (entry.resetAt <= now) store.delete(k);
    }
  }
  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  return true;
}

function getClientIp(req: ApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (Array.isArray(fwd) && fwd.length > 0) {
    return fwd[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function getAllowedTemplates(): Set<string> {
  const pnlTemplate = (process.env.PRIMUS_TEMPLATE_PNL || process.env.VITE_TEMPLATE_PNL)?.trim();
  const ownershipTemplate = (
    process.env.PRIMUS_TEMPLATE_OWNERSHIP || process.env.VITE_TEMPLATE_OWNERSHIP
  )?.trim();
  const kycTemplate = (
    process.env.PRIMUS_TEMPLATE_KYC_BINANCE || process.env.VITE_TEMPLATE_KYC_BINANCE
  )?.trim();

  const allowed = new Set<string>();
  if (pnlTemplate) allowed.add(pnlTemplate);
  if (ownershipTemplate) allowed.add(ownershipTemplate);
  if (kycTemplate) allowed.add(kycTemplate);
  return allowed;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const now = Date.now();
  const clientIp = getClientIp(req);
  if (!checkRateLimit(ipRateLimits, clientIp, MAX_IP_REQUESTS_PER_WINDOW, now)) {
    sendJson(res, 429, { error: 'Too many requests from IP. Try again later.' });
    return;
  }

  const appId = (process.env.PRIMUS_APP_ID || process.env.VITE_PRIMUS_APP_ID)?.trim();
  const appSecret = process.env.PRIMUS_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    sendJson(res, 500, { error: 'Signing service is not configured.' });
    return;
  }

  const allowedTemplates = getAllowedTemplates();
  if (allowedTemplates.size === 0) {
    sendJson(res, 500, { error: 'No attestation templates are configured.' });
    return;
  }

  let bodyObj: unknown = req.body;
  if (typeof bodyObj === 'string') {
    if (Buffer.byteLength(bodyObj, 'utf8') > MAX_BODY_BYTES) {
      sendJson(res, 413, { error: 'Request payload too large.' });
      return;
    }
    try {
      bodyObj = JSON.parse(bodyObj);
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON body.' });
      return;
    }
  }

  if (!bodyObj || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) {
    sendJson(res, 400, { error: 'Expected JSON object body with signParams.' });
    return;
  }

  const signParams = (bodyObj as { signParams?: unknown }).signParams;
  if (typeof signParams !== 'string' || signParams.length === 0) {
    sendJson(res, 400, { error: 'Missing signParams string.' });
    return;
  }
  if (Buffer.byteLength(signParams, 'utf8') > MAX_BODY_BYTES) {
    sendJson(res, 413, { error: 'signParams payload too large.' });
    return;
  }

  let attRequest: ParsedAttRequest;
  try {
    const parsed: unknown = JSON.parse(signParams);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { error: 'signParams must serialize a JSON object.' });
      return;
    }
    attRequest = parsed as ParsedAttRequest;
  } catch {
    sendJson(res, 400, { error: 'signParams is not valid JSON.' });
    return;
  }

  if (attRequest.appId !== appId) {
    sendJson(res, 403, { error: 'Invalid appId.' });
    return;
  }

  if (
    typeof attRequest.attTemplateID !== 'string' ||
    !allowedTemplates.has(attRequest.attTemplateID)
  ) {
    sendJson(res, 403, { error: 'Template ID is not allowlisted.' });
    return;
  }

  if (
    typeof attRequest.userAddress !== 'string' ||
    !EVM_ADDRESS_RE.test(attRequest.userAddress) ||
    attRequest.userAddress.toLowerCase() === ZERO_ADDRESS
  ) {
    sendJson(res, 400, { error: 'Invalid or zero userAddress.' });
    return;
  }

  if (
    typeof attRequest.timestamp !== 'number' ||
    !Number.isFinite(attRequest.timestamp) ||
    Math.abs(now - attRequest.timestamp) > MAX_TIMESTAMP_DRIFT_MS
  ) {
    sendJson(res, 400, { error: 'Timestamp must be within +-5 minutes of server time.' });
    return;
  }

  if (
    !checkRateLimit(
      walletRateLimits,
      attRequest.userAddress.toLowerCase(),
      MAX_WALLET_REQUESTS_PER_WINDOW,
      now
    )
  ) {
    sendJson(res, 429, { error: 'Too many signing requests for this wallet. Try again later.' });
    return;
  }

  try {
    const primusZKTLS = new PrimusZKTLS();
    await primusZKTLS.init(appId, appSecret);
    const signResult = await primusZKTLS.sign(signParams);
    sendJson(res, 200, { signResult });
  } catch {
    sendJson(res, 500, { error: 'Failed to sign attestation request.' });
  }
}

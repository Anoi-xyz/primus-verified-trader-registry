import { PrimusZKTLS } from '@primuslabs/zktls-js-sdk';
import type { PrimusRawAttestation } from '../contracts/registry';

export type AlgorithmMode = 'proxytls' | 'mpctls';

const INIT_TIMEOUT_MS = 15_000;
const SIGN_TIMEOUT_MS = 15_000;
const ATTEST_TIMEOUT_MS = 150_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(message));
    }, ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function signRequestParams(signParams: string, stepLabel: string): Promise<string> {
  const controller = new AbortController();
  const res = await withTimeout(
    fetch('/api/primus-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signParams }),
      signal: controller.signal,
    }),
    SIGN_TIMEOUT_MS,
    `${stepLabel}: Timed out after ${SIGN_TIMEOUT_MS / 1000}s waiting for /api/primus-sign.`
  ).catch((err) => {
    controller.abort();
    throw err;
  });

  const json = (await res.json()) as { signResult?: string; error?: string };
  if (!res.ok || !json.signResult) {
    throw new Error(json.error || `${stepLabel}: Backend signing failed (HTTP ${res.status}).`);
  }
  return json.signResult;
}

async function ensurePrimusInitialized(
  sdkRef: { current: PrimusZKTLS | null },
  appId: string
): Promise<PrimusZKTLS> {
  if (!sdkRef.current) {
    sdkRef.current = new PrimusZKTLS();
  }
  const sdk = sdkRef.current;

  if (!sdk.isInitialized) {
    await withTimeout(
      sdk.init(appId),
      INIT_TIMEOUT_MS,
      `Timed out after ${INIT_TIMEOUT_MS / 1000}s initializing the Primus browser extension. Open/unlock the Primus extension in Chrome (>= v0.3.15), refresh this tab, and try again.`
    );
  }
  return sdk;
}

async function captureSingleProof(params: {
  sdk: PrimusZKTLS;
  templateId: string;
  userAddress: string;
  algoMode: AlgorithmMode;
  sha256Field?: string;
  stepLabel: string;
  onStatus: (detail: string) => void;
}): Promise<PrimusRawAttestation> {
  const { sdk, templateId, userAddress, algoMode, sha256Field, stepLabel, onStatus } = params;

  onStatus(`${stepLabel}: Signing request with backend...`);
  const request = sdk.generateRequestParams(templateId, userAddress);
  request.setAttMode({ algorithmType: algoMode, resultType: 'plain' });
  if (sha256Field) {
    request.setAttConditions([[{ field: sha256Field, op: 'SHA256' }]]);
  }

  const signResult = await signRequestParams(request.toJsonString(), stepLabel);

  onStatus(`${stepLabel}: Waiting for Primus extension (complete Binance prompt if shown)...`);
  const attestation = (await withTimeout(
    sdk.startAttestation(signResult),
    ATTEST_TIMEOUT_MS,
    `${stepLabel}: Timed out after ${ATTEST_TIMEOUT_MS / 1000}s waiting for the Primus extension.`
  )) as unknown as PrimusRawAttestation;

  const clientVerified = sdk.verifyAttestation(attestation as never);
  if (!clientVerified) {
    throw new Error(`${stepLabel}: Client-side Primus SDK signature check failed.`);
  }

  return attestation;
}

export async function generatePairedBinanceProofs(params: {
  sdkRef: { current: PrimusZKTLS | null };
  appId: string;
  pnlTemplateId: string;
  ownershipTemplateId: string;
  userAddress: string;
  algoMode: AlgorithmMode;
  onStep: (step: 'pnl' | 'ownership', detail: string) => void;
}): Promise<{
  pnlAttestation: PrimusRawAttestation;
  ownershipAttestation: PrimusRawAttestation;
}> {
  const { sdkRef, appId, pnlTemplateId, ownershipTemplateId, userAddress, algoMode, onStep } =
    params;

  onStep('pnl', '1/3 PnL proof: Initializing Primus SDK...');
  const sdk = await ensurePrimusInitialized(sdkRef, appId);

  const pnlAttestation = await captureSingleProof({
    sdk,
    templateId: pnlTemplateId,
    userAddress,
    algoMode,
    stepLabel: '1/3 PnL proof',
    onStatus: (detail) => onStep('pnl', detail),
  });

  onStep('ownership', '2/3 Ownership proof: Generating SHA256 account proof...');
  const ownershipAttestation = await captureSingleProof({
    sdk,
    templateId: ownershipTemplateId,
    userAddress,
    algoMode,
    sha256Field: 'userId',
    stepLabel: '2/3 Ownership proof',
    onStatus: (detail) => onStep('ownership', detail),
  });

  return { pnlAttestation, ownershipAttestation };
}

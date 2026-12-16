import { PrimusZKTLS } from '@primuslabs/zktls-js-sdk';
import type { PrimusRawAttestation } from '../contracts/registry';

export type AlgorithmMode = 'proxytls' | 'mpctls';
type AttConditions = Parameters<
  ReturnType<PrimusZKTLS['generateRequestParams']>['setAttConditions']
>[0];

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

async function captureProof(params: {
  sdk: PrimusZKTLS;
  templateId: string;
  userAddress: string;
  algoMode: AlgorithmMode;
  attConditions?: AttConditions;
  stepLabel: string;
  onStatus: (detail: string) => void;
}): Promise<PrimusRawAttestation> {
  const { sdk, templateId, userAddress, algoMode, attConditions, stepLabel, onStatus } = params;

  onStatus(`${stepLabel}: Signing request with backend...`);
  const request = sdk.generateRequestParams(templateId, userAddress);
  request.setAttMode({ algorithmType: algoMode, resultType: 'plain' });
  if (attConditions) {
    request.setAttConditions(attConditions);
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

function buildKycConditions(): AttConditions {
  return [
    [
      { field: 'userId', op: 'SHA256' },
      { field: 'kycStatus', op: 'REVEAL_STRING' },
      { field: 'passKycLevel', op: 'REVEAL_STRING' },
    ],
  ];
}

export async function generateV2TierAndKycProofs(params: {
  sdkRef: { current: PrimusZKTLS | null };
  appId: string;
  pnlTemplateId: string;
  kycTemplateId: string;
  userAddress: string;
  algoMode: AlgorithmMode;
  tierLabel: string;
  thresholdValue: string;
  onFirstProofTimestamp: (timestampMs: number) => void;
  onStep: (step: 'pnl' | 'kyc', detail: string) => void;
}): Promise<{
  thresholdAttestation: PrimusRawAttestation;
  kycAttestation: PrimusRawAttestation;
  firstProofTimestampMs: number;
}> {
  const {
    sdkRef,
    appId,
    pnlTemplateId,
    kycTemplateId,
    userAddress,
    algoMode,
    tierLabel,
    thresholdValue,
    onFirstProofTimestamp,
    onStep,
  } = params;

  onStep('pnl', `1/3 ${tierLabel} threshold proof: Initializing Primus SDK...`);
  const sdk = await ensurePrimusInitialized(sdkRef, appId);

  const thresholdAttestation = await captureProof({
    sdk,
    templateId: pnlTemplateId,
    userAddress,
    algoMode,
    attConditions: [[{ field: 'spotPnlRate', op: '>', value: thresholdValue }]],
    stepLabel: `1/3 ${tierLabel} threshold proof`,
    onStatus: (detail) => onStep('pnl', detail),
  });

  const firstProofTimestampMs =
    Number(thresholdAttestation.timestamp) > 0
      ? Number(thresholdAttestation.timestamp)
      : Date.now();
  onFirstProofTimestamp(firstProofTimestampMs);

  onStep('kyc', '2/3 Binance KYC proof: Requesting hashed userId + KYC status...');
  const kycAttestation = await captureProof({
    sdk,
    templateId: kycTemplateId,
    userAddress,
    algoMode,
    attConditions: buildKycConditions(),
    stepLabel: '2/3 Binance KYC proof',
    onStatus: (detail) => onStep('kyc', detail),
  });

  return { thresholdAttestation, kycAttestation, firstProofTimestampMs };
}

export async function generateV2KycOnlyProof(params: {
  sdkRef: { current: PrimusZKTLS | null };
  appId: string;
  kycTemplateId: string;
  userAddress: string;
  algoMode: AlgorithmMode;
  onFirstProofTimestamp: (timestampMs: number) => void;
  onStep: (detail: string) => void;
}): Promise<{
  kycAttestation: PrimusRawAttestation;
  firstProofTimestampMs: number;
}> {
  const { sdkRef, appId, kycTemplateId, userAddress, algoMode, onFirstProofTimestamp, onStep } =
    params;

  onStep('1/2 Binance KYC proof: Initializing Primus SDK...');
  const sdk = await ensurePrimusInitialized(sdkRef, appId);

  const kycAttestation = await captureProof({
    sdk,
    templateId: kycTemplateId,
    userAddress,
    algoMode,
    attConditions: buildKycConditions(),
    stepLabel: '1/2 Binance KYC proof',
    onStatus: onStep,
  });

  const firstProofTimestampMs =
    Number(kycAttestation.timestamp) > 0 ? Number(kycAttestation.timestamp) : Date.now();
  onFirstProofTimestamp(firstProofTimestampMs);

  return { kycAttestation, firstProofTimestampMs };
}

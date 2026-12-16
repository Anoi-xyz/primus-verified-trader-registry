import { useRef, useState } from 'react';
import { PrimusZKTLS } from '@primuslabs/zktls-js-sdk';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { sepolia } from 'wagmi/chains';
import { appConfig } from './config';

type AlgorithmMode = 'proxytls' | 'mpctls';
type SpikeKind = 'pnl' | 'ownership' | 'pnl-threshold' | 'kyc-raw' | 'kyc-hashed';
type KycConditionMode = 'separate' | 'sha256-only' | 'sha256-ex';

const INIT_TIMEOUT_MS = 15_000;
const SIGN_TIMEOUT_MS = 15_000;
const ATTEST_TIMEOUT_MS = 150_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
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

function formatDetailedError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  if (err && typeof err === 'object') {
    const obj = err as {
      code?: string;
      subCode?: string;
      message?: string;
      data?: unknown;
      toJSON?: () => unknown;
    };
    try {
      if (typeof obj.toJSON === 'function') {
        return JSON.stringify(obj.toJSON(), null, 2);
      }
      return JSON.stringify(obj, null, 2);
    } catch {
      return [obj.code, obj.subCode, obj.message].filter(Boolean).join(' — ');
    }
  }
  return String(err);
}

export default function SpikePage() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending: isConnecting, error: connectError } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  const primusRef = useRef<PrimusZKTLS | null>(null);
  const [algoMode, setAlgoMode] = useState<AlgorithmMode>('proxytls');
  const [threshold, setThreshold] = useState<string>('-0.05');
  const [thresholdFile, setThresholdFile] = useState<
    'pnl-threshold-attestation.json' | 'pnl-threshold-zero-attestation.json'
  >('pnl-threshold-attestation.json');
  const [kycConditionMode, setKycConditionMode] = useState<KycConditionMode>('separate');
  const [status, setStatus] = useState<string>('');
  const [stepLogs, setStepLogs] = useState<string[]>([]);
  const [error, setError] = useState<string>('');
  const [isAttesting, setIsAttesting] = useState<boolean>(false);
  const [activeKind, setActiveKind] = useState<SpikeKind>('pnl-threshold');
  const [attestation, setAttestation] = useState<Record<string, unknown> | null>(null);
  const [sdkVerifyResult, setSdkVerifyResult] = useState<boolean | null>(null);
  const [savedPath, setSavedPath] = useState<string>('');

  function logStep(message: string, detail?: unknown) {
    const line = `[${new Date().toLocaleTimeString()}] ${message}`;
    if (detail !== undefined) {
      console.log('[Primus Phase4A Spike]', message, detail);
    } else {
      console.log('[Primus Phase4A Spike]', message);
    }
    setStatus(message);
    setStepLogs((prev) => [...prev, line]);
  }

  async function runSpikeAttestation(kind: SpikeKind) {
    setError('');
    setSavedPath('');
    setSdkVerifyResult(null);
    setStepLogs([]);
    setAttestation(null);
    setActiveKind(kind);

    const kycTemplateId = import.meta.env.VITE_TEMPLATE_KYC_BINANCE?.trim() || '';
    const templateId =
      kind === 'ownership'
        ? appConfig.ownershipTemplateId
        : kind === 'kyc-raw' || kind === 'kyc-hashed'
          ? kycTemplateId
          : appConfig.pnlTemplateId;

    if (!isConnected || !address) {
      setError('Connect your wallet first.');
      return;
    }
    if (!appConfig.primusAppId || !templateId) {
      setError(
        kind === 'kyc-raw' || kind === 'kyc-hashed'
          ? 'Missing VITE_TEMPLATE_KYC_BINANCE in .env (set VITE_TEMPLATE_KYC_BINANCE=9859330b-b94f-47a4-8f13-0ca56dabe273 and restart dev server).'
          : 'Missing VITE_PRIMUS_APP_ID, VITE_TEMPLATE_PNL, or VITE_TEMPLATE_OWNERSHIP in .env.'
      );
      return;
    }
    if (kind === 'pnl-threshold' && !threshold.trim()) {
      setError('Enter a threshold value (e.g. -0.05 or 0).');
      return;
    }

    const fileName =
      kind === 'pnl-threshold'
        ? thresholdFile
        : kind === 'kyc-raw'
          ? 'kyc-binance-raw-attestation.json'
          : kind === 'kyc-hashed'
            ? 'kyc-binance-attestation.json'
            : kind === 'ownership'
              ? 'ownership-attestation.json'
              : 'pnl-attestation.json';
    const expectedPath =
      kind === 'kyc-raw' ? `spike/local/${fileName}` : `contracts/test/fixtures/${fileName}`;

    setIsAttesting(true);
    try {
      logStep(`Step 1/6: Checking Primus extension (window.primus=${Boolean(window.primus)})...`);
      if (!primusRef.current) {
        primusRef.current = new PrimusZKTLS();
      }
      const sdk = primusRef.current;

      if (!sdk.isInitialized) {
        logStep(`Step 1/6: Initializing Primus SDK (timeout ${INIT_TIMEOUT_MS / 1000}s)...`);
        await withTimeout(
          sdk.init(appConfig.primusAppId),
          INIT_TIMEOUT_MS,
          `Timed out after ${INIT_TIMEOUT_MS / 1000}s waiting for Primus extension init().`
        );
        logStep(`Step 1/6 complete: Initialized (version=${sdk.padoExtensionVersion || 'unknown'}).`);
      }

      logStep(`Step 2/6: Building ${kind} request params...`);
      const request = sdk.generateRequestParams(templateId, address);
      request.setAttMode({ algorithmType: algoMode, resultType: 'plain' });

      if (kind === 'ownership') {
        request.setAttConditions([[{ field: 'userId', op: 'SHA256' }]]);
      } else if (kind === 'pnl-threshold') {
        request.setAttConditions([[{ field: 'spotPnlRate', op: '>', value: threshold.trim() }]]);
      } else if (kind === 'kyc-hashed') {
        if (kycConditionMode === 'separate') {
          request.setAttConditions([
            [
              { field: 'userId', op: 'SHA256' },
              { field: 'kycStatus', op: 'REVEAL_STRING' },
              { field: 'passKycLevel', op: 'REVEAL_STRING' },
            ],
          ]);
        } else if (kycConditionMode === 'sha256-only') {
          request.setAttConditions([[{ field: 'userId', op: 'SHA256' }]]);
        } else {
          request.setAttConditions([
            [
              { field: 'userId', op: 'SHA256_EX' },
              { field: 'kycStatus', op: 'REVEAL_STRING' },
              { field: 'passKycLevel', op: 'REVEAL_STRING' },
            ],
          ] as never);
        }
      }

      const requestStr = request.toJsonString();
      logStep('Step 2/6 complete: Serialized request.', JSON.parse(requestStr));

      logStep('Step 3/6: Signing via /api/primus-sign...');
      const signController = new AbortController();
      const signRes = await withTimeout(
        fetch('/api/primus-sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signParams: requestStr }),
          signal: signController.signal,
        }),
        SIGN_TIMEOUT_MS,
        'Timed out waiting for /api/primus-sign.'
      ).catch((err) => {
        signController.abort();
        throw err;
      });
      const signJson = (await signRes.json()) as { signResult?: string; error?: string };
      if (!signRes.ok || !signJson.signResult) {
        throw new Error(signJson.error || `Signing failed (HTTP ${signRes.status})`);
      }
      logStep('Step 3/6 complete: Received signed request.');

      logStep('Step 4/6: Starting Primus zkTLS attestation (follow extension prompt)...');
      const att = (await withTimeout(
        sdk.startAttestation(signJson.signResult),
        ATTEST_TIMEOUT_MS,
        `Timed out after ${ATTEST_TIMEOUT_MS / 1000}s waiting for startAttestation().`
      )) as unknown as Record<string, unknown>;
      setAttestation(att);
      logStep('Step 4/6 complete: Attestation returned.', att);

      logStep('Step 5/6: Running SDK verifyAttestation()...');
      const verified = sdk.verifyAttestation(att as never);
      setSdkVerifyResult(verified);
      logStep(`Step 5/6 complete: SDK verifyAttestation() = ${String(verified)}.`);

      logStep(`Step 6/6: Saving to ${expectedPath}...`);
      const saveRes = await fetch('/__spike/save-attestation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, fileName, attestation: att }),
      });
      const saveJson = (await saveRes.json()) as { saved?: string; error?: string };
      if (saveRes.ok) {
        setSavedPath(saveJson.saved || expectedPath);
        logStep(`Step 6/6 complete: Saved to ${saveJson.saved || expectedPath}.`);
      } else {
        throw new Error(saveJson.error || `Save endpoint returned HTTP ${saveRes.status}.`);
      }
    } catch (err) {
      primusRef.current = null;
      const detailed = formatDetailedError(err);
      console.error('[Primus Phase4A Spike] ERROR:', err, detailed);
      setError(detailed);
      setStatus('');
      setStepLogs((prev) => [...prev, `[${new Date().toLocaleTimeString()}] ERROR:\n${detailed}`]);
    } finally {
      setIsAttesting(false);
    }
  }

  function handleDownloadJson() {
    if (!attestation) return;
    const blob = new Blob([JSON.stringify(attestation, null, 2) + '\n'], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      activeKind === 'pnl-threshold'
        ? thresholdFile
        : activeKind === 'kyc-raw'
          ? 'kyc-binance-raw-attestation.json'
          : activeKind === 'kyc-hashed'
            ? 'kyc-binance-attestation.json'
            : `${activeKind}-attestation.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const injectedConnector = connectors[0];

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <div className="brand-title-row">
            <h1>Primus Phase 4A Spike — Threshold Operator (&gt;)</h1>
            <span className="demo-pill">Sepolia Spike</span>
          </div>
          <p>
            Tests <code>op: &apos;&gt;&apos;</code> on Binance <code>spotPnlRate</code> and saves fixtures under{' '}
            <code>contracts/test/fixtures/</code>.{' '}
            <a href="/">Back to main app</a>
          </p>
        </div>

        <div className="wallet-controls">
          {!isConnected ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isConnecting || !injectedConnector}
              onClick={() => injectedConnector && connect({ connector: injectedConnector })}
            >
              {isConnecting ? 'Connecting...' : 'Connect Wallet'}
            </button>
          ) : (
            <>
              <span className="wallet-chip">
                <code>{address}</code> ({chainId})
              </span>
              {chainId !== sepolia.id && (
                <button
                  type="button"
                  className="btn btn-warning btn-sm"
                  onClick={() => switchChain({ chainId: sepolia.id })}
                >
                  Switch to Sepolia
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => disconnect()}>
                Disconnect
              </button>
            </>
          )}
        </div>
      </header>

      {connectError && <div className="alert alert-error">{connectError.message}</div>}

      <section className="card">
        <div className="card-header">
          <h2>Threshold Proof Test Controls</h2>
        </div>

        <div className="form-row">
          <label htmlFor="spike-mode" className="muted">
            Mode:
          </label>
          <select
            id="spike-mode"
            className="select"
            value={algoMode}
            onChange={(e) => setAlgoMode(e.target.value as AlgorithmMode)}
            disabled={isAttesting}
          >
            <option value="proxytls">proxytls (default)</option>
            <option value="mpctls">mpctls (fallback)</option>
          </select>

          <label htmlFor="spike-threshold" className="muted">
            Threshold (<code>spotPnlRate &gt;</code>):
          </label>
          <input
            id="spike-threshold"
            type="text"
            className="select"
            value={threshold}
            onChange={(e) => {
              const v = e.target.value;
              setThreshold(v);
              setThresholdFile(
                v.trim() === '0'
                  ? 'pnl-threshold-zero-attestation.json'
                  : 'pnl-threshold-attestation.json'
              );
            }}
            disabled={isAttesting}
            style={{ width: 120 }}
          />

          <label htmlFor="spike-file" className="muted">
            Save file:
          </label>
          <select
            id="spike-file"
            className="select"
            value={thresholdFile}
            onChange={(e) =>
              setThresholdFile(
                e.target.value as
                  | 'pnl-threshold-attestation.json'
                  | 'pnl-threshold-zero-attestation.json'
              )
            }
            disabled={isAttesting}
          >
            <option value="pnl-threshold-attestation.json">
              contracts/test/fixtures/pnl-threshold-attestation.json
            </option>
            <option value="pnl-threshold-zero-attestation.json">
              contracts/test/fixtures/pnl-threshold-zero-attestation.json
            </option>
          </select>
        </div>

        <div className="form-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!isConnected || isAttesting}
            onClick={() => void runSpikeAttestation('pnl-threshold')}
          >
            {isAttesting && activeKind === 'pnl-threshold'
              ? 'Generating PnL Threshold Proof...'
              : 'Get PnL threshold proof'}
          </button>

          <button
            type="button"
            className="btn"
            disabled={!isConnected || isAttesting}
            onClick={() => void runSpikeAttestation('pnl')}
          >
            Get PnL proof (REVEAL_STRING)
          </button>

          <button
            type="button"
            className="btn"
            disabled={!isConnected || isAttesting}
            onClick={() => void runSpikeAttestation('ownership')}
          >
            Get Ownership proof (SHA256)
          </button>
        </div>

        <hr style={{ border: 0, borderTop: '1px solid #334155', margin: '1rem 0' }} />

        <div className="form-row">
          <label htmlFor="kyc-mode" className="muted">
            Binance KYC hashed mode:
          </label>
          <select
            id="kyc-mode"
            className="select"
            value={kycConditionMode}
            onChange={(e) => setKycConditionMode(e.target.value as KycConditionMode)}
            disabled={isAttesting}
          >
            <option value="separate">
              SHA256(userId) + REVEAL_STRING(kycStatus, passKycLevel)
            </option>
            <option value="sha256-only">SHA256(userId) only</option>
            <option value="sha256-ex">
              SHA256_EX(userId) + REVEAL_STRING(kycStatus, passKycLevel)
            </option>
          </select>

          <button
            type="button"
            className="btn"
            disabled={!isConnected || isAttesting}
            onClick={() => void runSpikeAttestation('kyc-raw')}
          >
            {isAttesting && activeKind === 'kyc-raw'
              ? 'Generating KYC Raw Proof...'
              : 'Get Binance KYC proof (default -> spike/local/)'}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            disabled={!isConnected || isAttesting}
            onClick={() => void runSpikeAttestation('kyc-hashed')}
          >
            {isAttesting && activeKind === 'kyc-hashed'
              ? 'Generating KYC Hashed Proof...'
              : 'Get Binance KYC proof (SHA256 userId -> fixtures/)'}
          </button>
        </div>

        {status && <div className="note-box">{status}</div>}
        {error && (
          <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>
            Exact Error:
            {'\n'}
            {error}
          </div>
        )}

        {stepLogs.length > 0 && (
          <pre
            style={{
              background: '#0f172a',
              padding: '0.75rem',
              borderRadius: 8,
              overflowX: 'auto',
              fontSize: '0.82rem',
              marginTop: '0.75rem',
            }}
          >
            {stepLogs.join('\n')}
          </pre>
        )}
      </section>

      {attestation && (
        <section className="card">
          <div className="card-header">
            <h2>Saved Attestation Inspection</h2>
            <button type="button" className="btn btn-sm" onClick={handleDownloadJson}>
              Download JSON
            </button>
          </div>
          {savedPath && (
            <p className="muted">
              Saved to: <code>{savedPath}</code>
            </p>
          )}
          <p className="muted">
            SDK <code>verifyAttestation()</code>: <strong>{String(sdkVerifyResult)}</strong>
          </p>
          <pre
            style={{
              background: '#0f172a',
              padding: '0.85rem',
              borderRadius: 8,
              overflowX: 'auto',
              fontSize: '0.84rem',
            }}
          >
            {JSON.stringify(
              {
                data: attestation.data,
                attConditions: attestation.attConditions,
              },
              null,
              2
            )}
          </pre>
          <details style={{ marginTop: '0.75rem' }}>
            <summary className="muted" style={{ cursor: 'pointer' }}>
              Full Attestation JSON
            </summary>
            <pre
              style={{
                background: '#0f172a',
                padding: '0.85rem',
                borderRadius: 8,
                overflowX: 'auto',
                fontSize: '0.8rem',
              }}
            >
              {JSON.stringify(attestation, null, 2)}
            </pre>
          </details>
        </section>
      )}
    </div>
  );
}

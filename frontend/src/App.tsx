import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PrimusZKTLS } from '@primuslabs/zktls-js-sdk';
import { type Address, type Hex } from 'viem';
import {
  useAccount,
  useConnect,
  useDisconnect,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { appConfig, SEPOLIA_CHAIN_ID, SEPOLIA_EXPLORER_BASE } from './config';
import {
  DEFAULT_V2_THRESHOLDS,
  EXCHANGE_BINANCE,
  exchangeName,
  formatRegistryV2Error,
  formatThresholdPct,
  isCustomDemoThresholds,
  isPrimusConditionNotMetError,
  shortAddress,
  Tier,
  TIER_META,
  toContractAttestation,
  traderRegistryV2Abi,
  type TierThresholdsView,
  type TierValue,
} from './contracts/registryV2';
import { fetchLeaderboardEntriesV2, type LeaderboardEntryV2 } from './lib/leaderboard';
import {
  generateV2KycOnlyProof,
  generateV2TierAndKycProofs,
  type AlgorithmMode,
} from './lib/primusFlow';

type TargetChoice = 'gold' | 'silver' | 'bronze' | 'kyc-only';
type FlowStepKey = 'idle' | 'pnl' | 'kyc' | 'submitting' | 'done' | 'error';

interface TraderRecordV2View {
  tier: TierValue;
  kycPassed: boolean;
  exchangeId: Hex;
  accountHash: Hex;
  verifiedAtSec: number;
  expiresAtSec: number;
  kycLevel: string;
}

const MAX_ELAPSED_BEFORE_SUBMIT_MS = 12 * 60 * 1000;
const SIMULATE_TIMEOUT_MS = 20_000;
const WALLET_SIGN_TIMEOUT_MS = 120_000;
const RECEIPT_TIMEOUT_MS = 120_000;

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

function tierBadgeClass(tier: TierValue): string {
  if (tier === Tier.Gold) return 'tier-badge tier-gold';
  if (tier === Tier.Silver) return 'tier-badge tier-silver';
  if (tier === Tier.Bronze) return 'tier-badge tier-bronze';
  return 'tier-badge tier-none';
}

function formatDateTime(unixSec: number): string {
  if (unixSec <= 0) return '—';
  return new Date(unixSec * 1000).toLocaleString();
}

function formatCountdown(expiresAtSec: number, nowSec: number): string {
  const remaining = expiresAtSec - nowSec;
  if (remaining <= 0) return 'Expired';
  const days = Math.floor(remaining / 86_400);
  const hours = Math.floor((remaining % 86_400) / 3_600);
  const mins = Math.floor((remaining % 3_600) / 60);
  const secs = remaining % 60;
  return `${days}d ${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}

function targetToTier(target: TargetChoice): TierValue {
  if (target === 'gold') return Tier.Gold;
  if (target === 'silver') return Tier.Silver;
  if (target === 'bronze') return Tier.Bronze;
  return Tier.None;
}

function nextTargetDown(target: TargetChoice): TargetChoice | null {
  if (target === 'gold') return 'silver';
  if (target === 'silver') return 'bronze';
  if (target === 'bronze') return 'kyc-only';
  return null;
}

function getStepState(
  current: FlowStepKey,
  failedAt: 'pnl' | 'kyc' | 'submitting' | null,
  target: 'pnl' | 'kyc' | 'submitting'
): 'idle' | 'active' | 'done' | 'error' {
  if (current === 'error' && failedAt === target) return 'error';
  if (current === 'done') return 'done';

  const order = { pnl: 1, kyc: 2, submitting: 3 };
  const activeRank =
    current === 'pnl' ? 1 : current === 'kyc' ? 2 : current === 'submitting' ? 3 : 0;
  const failedRank = failedAt ? order[failedAt] : 0;
  const effectiveRank = current === 'error' ? failedRank : activeRank;

  if (effectiveRank === 0) return 'idle';
  if (order[target] < effectiveRank) return 'done';
  if (order[target] === effectiveRank && current !== 'error') return 'active';
  return 'idle';
}

export default function App() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending: isConnecting, error: connectError } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const sepoliaClient = usePublicClient({ chainId: SEPOLIA_CHAIN_ID });

  const primusRef = useRef<PrimusZKTLS | null>(null);

  const [selectedTarget, setSelectedTarget] = useState<TargetChoice>('bronze');
  const [algoMode, setAlgoMode] = useState<AlgorithmMode>('proxytls');
  const [kycConsent, setKycConsent] = useState<boolean>(false);

  const [thresholds, setThresholds] = useState<TierThresholdsView>(DEFAULT_V2_THRESHOLDS);
  const [thresholdsLoaded, setThresholdsLoaded] = useState<boolean>(false);

  const [flowStep, setFlowStep] = useState<FlowStepKey>('idle');
  const [failedStep, setFailedStep] = useState<'pnl' | 'kyc' | 'submitting' | null>(null);
  const [flowStatus, setFlowStatus] = useState<string>('');
  const [flowError, setFlowError] = useState<string>('');
  const [fallbackOffer, setFallbackOffer] = useState<TargetChoice | null>(null);
  const [firstProofMs, setFirstProofMs] = useState<number | null>(null);
  const [lastTxHash, setLastTxHash] = useState<Hex | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [myRecord, setMyRecord] = useState<TraderRecordV2View | null>(null);
  const [myBadgeBalance, setMyBadgeBalance] = useState<bigint>(0n);
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(false);
  const [statusError, setStatusError] = useState<string>('');

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntryV2[]>([]);
  const [isLoadingBoard, setIsLoadingBoard] = useState<boolean>(false);
  const [boardError, setBoardError] = useState<string>('');
  const [hideExpired, setHideExpired] = useState<boolean>(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const nowSec = Math.floor(nowMs / 1000);
  const registryAddress = appConfig.registryAddressV2;
  const wrongNetwork = isConnected && chainId !== SEPOLIA_CHAIN_ID;
  const injectedConnector = connectors[0];

  const loadThresholds = useCallback(async () => {
    if (!sepoliaClient || !registryAddress) return;
    try {
      const [bronze, silver, gold] = (await sepoliaClient.readContract({
        address: registryAddress,
        abi: traderRegistryV2Abi,
        functionName: 'getTierThresholds',
      })) as [string, string, string];
      setThresholds({ bronze, silver, gold });
      setThresholdsLoaded(true);
    } catch {
      setThresholdsLoaded(false);
    }
  }, [sepoliaClient, registryAddress]);

  const loadMyStatus = useCallback(async () => {
    if (!sepoliaClient || !registryAddress || !address) {
      setMyRecord(null);
      setMyBadgeBalance(0n);
      return;
    }

    setIsLoadingStatus(true);
    setStatusError('');
    try {
      const [rawRecord, badgeBalance] = await Promise.all([
        sepoliaClient.readContract({
          address: registryAddress,
          abi: traderRegistryV2Abi,
          functionName: 'getRecordV2',
          args: [address],
        }) as Promise<{
          tier: number;
          kycPassed: boolean;
          exchangeId: Hex;
          accountHash: Hex;
          verifiedAt: bigint;
          expiresAt: bigint;
          proofTimestamp: bigint;
          kycLevel: string;
        }>,
        sepoliaClient.readContract({
          address: registryAddress,
          abi: traderRegistryV2Abi,
          functionName: 'balanceOf',
          args: [address],
        }) as Promise<bigint>,
      ]);

      if (rawRecord.verifiedAt === 0n) {
        setMyRecord(null);
      } else {
        setMyRecord({
          tier: rawRecord.tier as TierValue,
          kycPassed: rawRecord.kycPassed,
          exchangeId: rawRecord.exchangeId,
          accountHash: rawRecord.accountHash,
          verifiedAtSec: Number(rawRecord.verifiedAt),
          expiresAtSec: Number(rawRecord.expiresAt),
          kycLevel: rawRecord.kycLevel,
        });
      }
      setMyBadgeBalance(badgeBalance);
    } catch (err) {
      setStatusError(`Could not read V2 status from Sepolia: ${formatRegistryV2Error(err)}`);
    } finally {
      setIsLoadingStatus(false);
    }
  }, [sepoliaClient, registryAddress, address]);

  const loadLeaderboard = useCallback(async () => {
    if (!sepoliaClient || !registryAddress) return;
    setIsLoadingBoard(true);
    setBoardError('');
    try {
      const entries = await fetchLeaderboardEntriesV2({
        publicClient: sepoliaClient,
        registryAddress,
        startBlock: appConfig.registryV2StartBlock,
      });
      setLeaderboard(entries);
    } catch (err) {
      setBoardError(`Failed to load Sepolia events: ${formatRegistryV2Error(err)}`);
    } finally {
      setIsLoadingBoard(false);
    }
  }, [sepoliaClient, registryAddress]);

  useEffect(() => {
    void loadThresholds();
    void loadLeaderboard();
  }, [loadThresholds, loadLeaderboard]);

  useEffect(() => {
    void loadMyStatus();
  }, [loadMyStatus]);

  const demoThresholdsActive = thresholdsLoaded && isCustomDemoThresholds(thresholds);

  const effectiveMyTier: TierValue = useMemo(() => {
    if (!myRecord) return Tier.None;
    if (nowSec >= myRecord.expiresAtSec) return Tier.None;
    return myRecord.tier;
  }, [myRecord, nowSec]);

  const isMyRecordExpired = Boolean(myRecord && nowSec >= myRecord.expiresAtSec);

  const visibleLeaderboard = useMemo(() => {
    const sorted = [...leaderboard].sort((a, b) => {
      const aExpired = nowSec >= a.expiresAtSec ? 1 : 0;
      const bExpired = nowSec >= b.expiresAtSec ? 1 : 0;
      if (aExpired !== bExpired) return aExpired - bExpired;
      if (b.tier !== a.tier) return b.tier - a.tier;
      return b.verifiedAtSec - a.verifiedAtSec;
    });

    return hideExpired ? sorted.filter((entry) => nowSec < entry.expiresAtSec) : sorted;
  }, [leaderboard, hideExpired, nowSec]);

  function getThresholdForTarget(target: TargetChoice): string {
    if (target === 'gold') return thresholds.gold;
    if (target === 'silver') return thresholds.silver;
    return thresholds.bronze;
  }

  function describeTarget(target: TargetChoice): string {
    if (target === 'gold') return `Gold (> ${formatThresholdPct(thresholds.gold)})`;
    if (target === 'silver') return `Silver (> ${formatThresholdPct(thresholds.silver)})`;
    if (target === 'bronze') return `Bronze (> ${formatThresholdPct(thresholds.bronze)})`;
    return 'KYC only (Tier None)';
  }

  function assertWithinTimeGuard(startMs: number): void {
    const elapsedMs = Date.now() - startMs;
    if (elapsedMs > MAX_ELAPSED_BEFORE_SUBMIT_MS) {
      throw new Error(
        `More than 12 minutes (${formatElapsed(elapsedMs)}) passed since your first proof was created. Proofs go stale on-chain at 15 minutes — please start again.`
      );
    }
  }

  async function handleStartVerification(overrideTarget?: TargetChoice) {
    const target = overrideTarget ?? selectedTarget;
    if (overrideTarget) {
      setSelectedTarget(overrideTarget);
    }

    setFlowError('');
    setFallbackOffer(null);
    setLastTxHash(null);
    setFailedStep(null);
    setFirstProofMs(null);

    if (!isConnected || !address) {
      setFlowError('Connect your wallet first.');
      return;
    }
    if (wrongNetwork) {
      setFlowError('Switch your wallet network to Ethereum Sepolia first.');
      return;
    }
    if (!kycConsent) {
      setFlowError(
        'Please tick the confirmation box acknowledging that your KYC level and Binance account hash will be published on Sepolia.'
      );
      return;
    }
    if (!registryAddress) {
      setFlowError('VITE_REGISTRY_ADDRESS_V2 is missing or invalid in environment configuration.');
      return;
    }
    if (!appConfig.primusAppId || !appConfig.kycBinanceTemplateId) {
      setFlowError('Missing VITE_PRIMUS_APP_ID or VITE_TEMPLATE_KYC_BINANCE in environment.');
      return;
    }
    if (target !== 'kyc-only' && !appConfig.pnlTemplateId) {
      setFlowError('Missing VITE_TEMPLATE_PNL in environment.');
      return;
    }
    if (!sepoliaClient) {
      setFlowError('Sepolia RPC client is not ready yet.');
      return;
    }

    let currentStage: 'pnl' | 'kyc' | 'submitting' = target === 'kyc-only' ? 'kyc' : 'pnl';
    setIsRunning(true);
    setFlowStep(currentStage);

    try {
      let contractCallArgs:
        | {
            functionName: 'verifyAndRegister';
            args: [Hex, number, ReturnType<typeof toContractAttestation>, ReturnType<typeof toContractAttestation>];
          }
        | {
            functionName: 'registerKycOnly';
            args: [Hex, ReturnType<typeof toContractAttestation>];
          };

      let proof1TimestampMs: number;

      if (target === 'kyc-only') {
        const { kycAttestation, firstProofTimestampMs } = await generateV2KycOnlyProof({
          sdkRef: primusRef,
          appId: appConfig.primusAppId,
          kycTemplateId: appConfig.kycBinanceTemplateId,
          userAddress: address,
          algoMode,
          onFirstProofTimestamp: (ms) => setFirstProofMs(ms),
          onStep: (detail) => {
            currentStage = 'kyc';
            setFlowStep('kyc');
            setFlowStatus(detail);
          },
        });
        proof1TimestampMs = firstProofTimestampMs;
        contractCallArgs = {
          functionName: 'registerKycOnly',
          args: [EXCHANGE_BINANCE, toContractAttestation(kycAttestation)],
        };
      } else {
        const claimedTier = targetToTier(target);
        const tierLabel = TIER_META[claimedTier].label;
        const thresholdVal = getThresholdForTarget(target);

        const { thresholdAttestation, kycAttestation, firstProofTimestampMs } =
          await generateV2TierAndKycProofs({
            sdkRef: primusRef,
            appId: appConfig.primusAppId,
            pnlTemplateId: appConfig.pnlTemplateId,
            kycTemplateId: appConfig.kycBinanceTemplateId,
            userAddress: address,
            algoMode,
            tierLabel,
            thresholdValue: thresholdVal,
            onFirstProofTimestamp: (ms) => setFirstProofMs(ms),
            onStep: (step, detail) => {
              currentStage = step;
              setFlowStep(step);
              setFlowStatus(detail);
            },
          });

        proof1TimestampMs = firstProofTimestampMs;
        contractCallArgs = {
          functionName: 'verifyAndRegister',
          args: [
            EXCHANGE_BINANCE,
            claimedTier,
            toContractAttestation(thresholdAttestation),
            toContractAttestation(kycAttestation),
          ],
        };
      }

      currentStage = 'submitting';
      setFlowStep('submitting');
      assertWithinTimeGuard(proof1TimestampMs);

      setFlowStatus('Dry-running transaction on Sepolia before opening wallet...');
      await withTimeout(
        sepoliaClient.simulateContract({
          address: registryAddress,
          abi: traderRegistryV2Abi,
          functionName: contractCallArgs.functionName,
          args: contractCallArgs.args,
          account: address as Address,
        }),
        SIMULATE_TIMEOUT_MS,
        'Dry run timed out on Sepolia RPC before opening your wallet.'
      );

      assertWithinTimeGuard(proof1TimestampMs);
      setFlowStatus(`Confirm ${contractCallArgs.functionName} in your wallet...`);

      const txHash = await withTimeout(
        writeContractAsync({
          address: registryAddress,
          abi: traderRegistryV2Abi,
          functionName: contractCallArgs.functionName,
          args: contractCallArgs.args,
          chainId: SEPOLIA_CHAIN_ID,
        }),
        WALLET_SIGN_TIMEOUT_MS,
        'Timed out waiting for wallet transaction confirmation.'
      );

      setLastTxHash(txHash);
      setFlowStatus('Transaction sent. Waiting for Sepolia block confirmation...');

      const receipt = await withTimeout(
        sepoliaClient.waitForTransactionReceipt({ hash: txHash }),
        RECEIPT_TIMEOUT_MS,
        'Timed out waiting for Sepolia confirmation. Check Etherscan for tx status.'
      );

      if (receipt.status !== 'success') {
        throw new Error('Transaction reverted on Sepolia.');
      }

      setFlowStep('done');
      setFlowStatus('Verified on Sepolia! Status and leaderboard updated.');
      await Promise.all([loadMyStatus(), loadLeaderboard()]);
    } catch (err) {
      primusRef.current = null;
      setFailedStep(currentStage);
      setFlowStep('error');
      setFlowStatus('');

      if (currentStage === 'pnl' && target !== 'kyc-only' && isPrimusConditionNotMetError(err)) {
        const nextTier = nextTargetDown(target);
        setFallbackOffer(nextTier);
        setFlowError(
          `Your Binance monthly Spot PnL does not meet ${describeTarget(target)} (Primus returned 00104).`
        );
      } else {
        setFlowError(formatRegistryV2Error(err));
      }
    } finally {
      setIsRunning(false);
    }
  }

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <div className="brand-title-row">
            <h1>Verified Trader Registry V2</h1>
            <span className="demo-pill">Sepolia Testnet Demo</span>
            <a href="#/" style={{ fontSize: '0.85rem' }}>
              Home
            </a>
          </div>
          <p>
            Prove monthly Binance Spot PnL tier (via zero-disclosure thresholds) and Binance KYC privately with Primus zkTLS.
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
                <code>{shortAddress(address ?? '')}</code>
                <span className="muted">
                  {chainId === SEPOLIA_CHAIN_ID ? 'Sepolia' : `Chain ${chainId}`}
                </span>
              </span>
              {wrongNetwork && (
                <button
                  type="button"
                  className="btn btn-warning btn-sm"
                  disabled={isSwitching}
                  onClick={() => switchChain({ chainId: SEPOLIA_CHAIN_ID })}
                >
                  {isSwitching ? 'Switching...' : 'Switch to Sepolia'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => disconnect()}
                disabled={isRunning}
              >
                Disconnect
              </button>
            </>
          )}
        </div>
      </header>

      {connectError && <div className="alert alert-error">{connectError.message}</div>}

      {wrongNetwork && (
        <div className="alert alert-warning">
          <span>
            Wrong network detected (Chain ID {chainId}). This Sepolia testnet demo requires Ethereum Sepolia ({SEPOLIA_CHAIN_ID}).
          </span>
          <button
            type="button"
            className="btn btn-warning btn-sm"
            disabled={isSwitching}
            onClick={() => switchChain({ chainId: SEPOLIA_CHAIN_ID })}
          >
            {isSwitching ? 'Switching...' : 'Switch to Sepolia'}
          </button>
        </div>
      )}

      {demoThresholdsActive && (
        <div className="alert alert-info">
          <div>
            <strong>Demo thresholds active:</strong> Bronze &gt;{' '}
            <code>{thresholds.bronze}</code> ({formatThresholdPct(thresholds.bronze)}), Silver &gt;{' '}
            <code>{thresholds.silver}</code> ({formatThresholdPct(thresholds.silver)}), Gold &gt;{' '}
            <code>{thresholds.gold}</code> ({formatThresholdPct(thresholds.gold)}). Standard defaults are{' '}
            <code>0</code>, <code>0.05</code>, <code>0.15</code>.
          </div>
        </div>
      )}

      {!registryAddress && (
        <div className="alert alert-error">
          Configuration error: <code>VITE_REGISTRY_ADDRESS_V2</code> is missing or invalid.
        </div>
      )}

      <div className="grid-two">
        <section className="card">
          <div className="card-header">
            <h2>Verify Binance PnL &amp; KYC</h2>
            <span className="muted">Sepolia V2</span>
          </div>
          <p className="muted" style={{ marginTop: 0 }}>
            Choose a tier target. The PnL threshold proof runs <strong>first</strong> and the Binance KYC proof runs <strong>last</strong> so both stay inside the 10-minute pair window and 15-minute freshness limit.
          </p>

          <div className="target-grid" role="radiogroup" aria-label="Target verification tier">
            {(['gold', 'silver', 'bronze', 'kyc-only'] as const).map((choice) => {
              const selected = selectedTarget === choice;
              const sub =
                choice === 'kyc-only'
                  ? 'None · no badge'
                  : `PnL > ${formatThresholdPct(getThresholdForTarget(choice))}`;
              const title =
                choice === 'kyc-only'
                  ? 'KYC only'
                  : choice.charAt(0).toUpperCase() + choice.slice(1);
              return (
                <button
                  key={choice}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isRunning}
                  className={`target-btn ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedTarget(choice);
                    setFallbackOffer(null);
                    setFlowError('');
                  }}
                >
                  <span className="target-title">{title}</span>
                  <span className="target-sub">{sub}</span>
                </button>
              );
            })}
          </div>

          {selectedTarget === 'kyc-only' &&
            myRecord &&
            !isMyRecordExpired &&
            effectiveMyTier >= Tier.Bronze && (
              <div className="note-box">
                Submitting <strong>KYC only</strong> will replace your active{' '}
                <strong>{TIER_META[effectiveMyTier].label}</strong> record with <strong>Tier.None</strong>.
              </div>
            )}

          <label className="consent-box">
            <input
              type="checkbox"
              checked={kycConsent}
              disabled={isRunning}
              onChange={(e) => setKycConsent(e.target.checked)}
            />
            <span>
              This will publish your KYC level (for example INTERMEDIATE) and a hash of your Binance account ID on Sepolia
            </span>
          </label>

          <div className="form-row">
            <label htmlFor="algo-mode" className="muted">
              Proof mode:
            </label>
            <select
              id="algo-mode"
              className="select"
              value={algoMode}
              onChange={(e) => setAlgoMode(e.target.value as AlgorithmMode)}
              disabled={isRunning}
            >
              <option value="proxytls">proxytls (default)</option>
              <option value="mpctls">mpctls (fallback if proxy IP blocked)</option>
            </select>

            <button
              type="button"
              className="btn btn-primary"
              disabled={!isConnected || wrongNetwork || isRunning || !registryAddress || !kycConsent}
              onClick={() => void handleStartVerification()}
            >
              {isRunning
                ? 'Verification in Progress...'
                : selectedTarget === 'kyc-only'
                  ? 'Verify KYC only'
                  : `Verify ${selectedTarget.charAt(0).toUpperCase() + selectedTarget.slice(1)} + KYC`}
            </button>
          </div>

          <div className="steps" aria-label="Verification progress">
            <div
              className={`step-pill ${
                selectedTarget === 'kyc-only'
                  ? 'done'
                  : getStepState(flowStep, failedStep, 'pnl')
              }`}
            >
              {selectedTarget === 'kyc-only'
                ? '1/2 Skipped (KYC only)'
                : `1/3 ${selectedTarget.charAt(0).toUpperCase() + selectedTarget.slice(1)} threshold`}
            </div>
            <div className={`step-pill ${getStepState(flowStep, failedStep, 'kyc')}`}>
              {selectedTarget === 'kyc-only' ? '1/2 Binance KYC proof' : '2/3 Binance KYC proof'}
            </div>
            <div className={`step-pill ${getStepState(flowStep, failedStep, 'submitting')}`}>
              {selectedTarget === 'kyc-only' ? '2/2 Submitting' : '3/3 Submitting'}
            </div>
          </div>

          {firstProofMs !== null && (
            <div className="note-box">
              Elapsed since 1st proof: <strong>{formatElapsed(nowMs - firstProofMs)}</strong> (12m 00s safety stop; proofs expire on-chain at 15m).
            </div>
          )}

          {flowStatus && (
            <div className={flowStep === 'done' ? 'alert alert-success' : 'note-box'}>
              {flowStatus}
              {lastTxHash && (
                <div style={{ marginTop: '0.35rem' }}>
                  Tx:{' '}
                  <a
                    href={`${SEPOLIA_EXPLORER_BASE}/tx/${lastTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shortAddress(lastTxHash)}
                  </a>
                </div>
              )}
            </div>
          )}

          {flowError && (
            <div className="alert alert-error">
              <div>{flowError}</div>
              {fallbackOffer && (
                <div style={{ marginTop: '0.65rem' }}>
                  <button
                    type="button"
                    className="btn btn-warning btn-sm"
                    onClick={() => {
                      setSelectedTarget(fallbackOffer);
                      setFallbackOffer(null);
                      setFlowError('');
                      setFlowStep('idle');
                    }}
                  >
                    Try {describeTarget(fallbackOffer)} instead
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-header">
            <h2>My Trader Status</h2>
            {isConnected && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={isLoadingStatus}
                onClick={() => void loadMyStatus()}
              >
                {isLoadingStatus ? 'Refreshing...' : 'Refresh'}
              </button>
            )}
          </div>

          {!isConnected ? (
            <p className="muted">
              Connect your wallet to inspect your Sepolia V2 tier, KYC level, expiry countdown, and badge.
            </p>
          ) : statusError ? (
            <div className="alert alert-error">{statusError}</div>
          ) : !myRecord ? (
            <>
              <div className="status-grid">
                <div className="stat-box">
                  <div className="stat-label">Current Tier</div>
                  <div className="stat-value">
                    <span className={tierBadgeClass(Tier.None)}>None</span>
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">KYC Level</div>
                  <div className="stat-value">Not verified</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Soulbound Badge</div>
                  <div className="stat-value">No Badge</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Expiry / Countdown</div>
                  <div className="stat-value">—</div>
                </div>
              </div>
              <div className="note-box">
                No Sepolia V2 verification recorded for <code>{shortAddress(address ?? '')}</code> yet.
              </div>
            </>
          ) : (
            <>
              <div className="status-grid">
                <div className="stat-box">
                  <div className="stat-label">Current Tier</div>
                  <div className="stat-value">
                    <span className={tierBadgeClass(effectiveMyTier)}>
                      {TIER_META[effectiveMyTier].label}
                    </span>
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">KYC Status &amp; Level</div>
                  <div className="stat-value">
                    {myRecord.kycPassed ? `Passed · ${myRecord.kycLevel}` : 'Not passed'}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Soulbound Badge</div>
                  <div className="stat-value">
                    {myBadgeBalance > 0n
                      ? effectiveMyTier >= Tier.Bronze
                        ? 'Owned (Active)'
                        : 'Owned (Inactive / None)'
                      : 'No Badge (Bronze+ required)'}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Expires On</div>
                  <div className="stat-value">{formatDateTime(myRecord.expiresAtSec)}</div>
                </div>
              </div>

              <div className="note-box">
                Countdown: <strong>{formatCountdown(myRecord.expiresAtSec, nowSec)}</strong>
                {effectiveMyTier === Tier.None && (
                  <div style={{ marginTop: '0.35rem' }}>
                    {isMyRecordExpired
                      ? 'Your verification has expired and now counts as None. Re-verify to renew for another 30 days.'
                      : 'Registered at Tier.None (KYC verified, no badge minted). Verify a Bronze or higher threshold proof anytime to mint your badge.'}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-header">
          <div>
            <h2>Verified Traders Leaderboard (Sepolia V2)</h2>
            <div className="muted">
              Indexed from <code>TraderVerifiedV2</code> events starting at block{' '}
              <code>{appConfig.registryV2StartBlock.toString()}</code>
            </div>
          </div>

          <div className="wallet-controls">
            <label
              className="muted"
              style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}
            >
              <input
                type="checkbox"
                checked={hideExpired}
                onChange={(e) => setHideExpired(e.target.checked)}
              />
              Hide expired
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={isLoadingBoard}
              onClick={() => void loadLeaderboard()}
            >
              {isLoadingBoard ? 'Loading...' : 'Refresh'}
            </button>
          </div>
        </div>

        {boardError && <div className="alert alert-error">{boardError}</div>}

        {visibleLeaderboard.length === 0 ? (
          <p className="muted">
            {isLoadingBoard ? 'Scanning Sepolia logs...' : 'No V2 verifications found yet.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th>Tier</th>
                  <th>KYC Level</th>
                  <th>Exchange</th>
                  <th>Verified</th>
                  <th>Expires</th>
                </tr>
              </thead>
              <tbody>
                {visibleLeaderboard.map((entry) => {
                  const expired = nowSec >= entry.expiresAtSec;
                  const activeTier = expired ? Tier.None : entry.tier;
                  return (
                    <tr key={entry.trader} className={expired ? 'row-expired' : undefined}>
                      <td>
                        <a
                          href={`${SEPOLIA_EXPLORER_BASE}/address/${entry.trader}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <code>{shortAddress(entry.trader)}</code>
                        </a>
                      </td>
                      <td>
                        <span className={tierBadgeClass(activeTier)}>
                          {TIER_META[activeTier].label}
                        </span>
                      </td>
                      <td>{entry.kycPassed ? entry.kycLevel : '—'}</td>
                      <td>{exchangeName(entry.exchangeId)}</td>
                      <td>{formatDateTime(entry.verifiedAtSec)}</td>
                      <td>
                        {formatDateTime(entry.expiresAtSec)}{' '}
                        <span className="muted">{expired ? '(Expired)' : '(Active)'}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid-two">
        <section className="card">
          <div className="card-header">
            <h2>How it works</h2>
          </div>
          <ol className="info-list">
            <li>
              <strong>Zero-disclosure PnL threshold:</strong> Your browser extension proves{' '}
              <code>spotPnlRate &gt; threshold</code> for Gold, Silver, or Bronze with{' '}
              <code>data: &quot;&#123;&#125;&quot;</code> — no PnL digits ever leave your machine.
            </li>
            <li>
              <strong>Binance KYC proof:</strong> A second proof verifies your passing Binance KYC status and level alongside <code>SHA256(userId)</code> so one Binance account links to one wallet.
            </li>
            <li>
              <strong>Dry-run &amp; soulbound badge:</strong> A Sepolia simulation checks validity before your wallet opens. Records last up to 30 days; Bronze+ mints a non-transferable ERC-721 badge.
            </li>
          </ol>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Known limits</h2>
          </div>
          <ul className="info-list">
            <li>
              <strong>Public KYC metadata:</strong> Your KYC level (for example <code>INTERMEDIATE</code>) is stored publicly on-chain next to your hashed Binance account ID.
            </li>
            <li>
              <strong>Two-session limit:</strong> The PnL proof and KYC proof cannot be cryptographically tied to the same Binance account on-chain (both must fall within a 10-minute pair window).
            </li>
            <li>
              <strong>15-minute freshness window:</strong> Submission stops automatically if more than 12 minutes have elapsed since the 1st proof.
            </li>
            <li>
              <strong>Snapshot &amp; lost-key permanence:</strong> PnL reflects this month&apos;s spot PnL rate as a snapshot at proof time (valid up to 30 days). Lost wallet keys keep their Binance account hash linked forever.
            </li>
          </ul>
        </section>
      </div>

      <footer className="footer-meta">
        Sepolia Testnet Demo &middot; TraderRegistryV2:{' '}
        {registryAddress ? (
          <a
            href={`${SEPOLIA_EXPLORER_BASE}/address/${registryAddress}`}
            target="_blank"
            rel="noreferrer"
          >
            <code>{registryAddress}</code>
          </a>
        ) : (
          <span>unconfigured</span>
        )}
        {import.meta.env.DEV && (
          <>
            {' '}
            &middot; <a href="/?spike=1">Dev Spike Page</a>
          </>
        )}
      </footer>
    </div>
  );
}

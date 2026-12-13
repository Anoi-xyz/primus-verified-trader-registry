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
  EXCHANGE_BINANCE,
  exchangeName,
  formatRegistryError,
  shortAddress,
  Tier,
  TIER_META,
  toContractAttestation,
  traderRegistryAbi,
  type TierValue,
} from './contracts/registry';
import { fetchLeaderboardEntries, type LeaderboardEntry } from './lib/leaderboard';
import { generatePairedBinanceProofs, type AlgorithmMode } from './lib/primusFlow';

type FlowStepKey = 'idle' | 'pnl' | 'ownership' | 'submitting' | 'done' | 'error';

interface TraderRecordView {
  tier: TierValue;
  exchangeId: Hex;
  accountHash: Hex;
  verifiedAtSec: number;
  expiresAtSec: number;
}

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

function getStepState(
  current: FlowStepKey,
  failedAt: 'pnl' | 'ownership' | 'submitting' | null,
  target: 'pnl' | 'ownership' | 'submitting'
): 'idle' | 'active' | 'done' | 'error' {
  if (current === 'error' && failedAt === target) return 'error';
  if (current === 'done') return 'done';

  const order = { pnl: 1, ownership: 2, submitting: 3 };
  const activeRank =
    current === 'pnl' ? 1 : current === 'ownership' ? 2 : current === 'submitting' ? 3 : 0;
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

  const [algoMode, setAlgoMode] = useState<AlgorithmMode>('proxytls');
  const [flowStep, setFlowStep] = useState<FlowStepKey>('idle');
  const [failedStep, setFailedStep] = useState<'pnl' | 'ownership' | 'submitting' | null>(null);
  const [flowStatus, setFlowStatus] = useState<string>('');
  const [flowError, setFlowError] = useState<string>('');
  const [lastTxHash, setLastTxHash] = useState<Hex | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);

  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [myRecord, setMyRecord] = useState<TraderRecordView | null>(null);
  const [myBadgeBalance, setMyBadgeBalance] = useState<bigint>(0n);
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(false);
  const [statusError, setStatusError] = useState<string>('');

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [isLoadingBoard, setIsLoadingBoard] = useState<boolean>(false);
  const [boardError, setBoardError] = useState<string>('');
  const [hideExpired, setHideExpired] = useState<boolean>(false);

  // Live 1-second clock for expiry countdown and expired leaderboard status.
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const registryAddress = appConfig.registryAddress;
  const wrongNetwork = isConnected && chainId !== SEPOLIA_CHAIN_ID;
  const injectedConnector = connectors[0];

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
          abi: traderRegistryAbi,
          functionName: 'getRecord',
          args: [address],
        }) as Promise<{
          tier: number;
          exchangeId: Hex;
          accountHash: Hex;
          verifiedAt: bigint;
          expiresAt: bigint;
          proofTimestamp: bigint;
        }>,
        sepoliaClient.readContract({
          address: registryAddress,
          abi: traderRegistryAbi,
          functionName: 'balanceOf',
          args: [address],
        }) as Promise<bigint>,
      ]);

      if (rawRecord.verifiedAt === 0n) {
        setMyRecord(null);
      } else {
        setMyRecord({
          tier: rawRecord.tier as TierValue,
          exchangeId: rawRecord.exchangeId,
          accountHash: rawRecord.accountHash,
          verifiedAtSec: Number(rawRecord.verifiedAt),
          expiresAtSec: Number(rawRecord.expiresAt),
        });
      }
      setMyBadgeBalance(badgeBalance);
    } catch (err) {
      setStatusError(`Could not read your status from Sepolia: ${formatRegistryError(err)}`);
    } finally {
      setIsLoadingStatus(false);
    }
  }, [sepoliaClient, registryAddress, address]);

  const loadLeaderboard = useCallback(async () => {
    if (!sepoliaClient || !registryAddress) return;
    setIsLoadingBoard(true);
    setBoardError('');
    try {
      const entries = await fetchLeaderboardEntries({
        publicClient: sepoliaClient,
        registryAddress,
        startBlock: appConfig.registryStartBlock,
      });
      setLeaderboard(entries);
    } catch (err) {
      setBoardError(`Failed to load Sepolia events: ${formatRegistryError(err)}`);
    } finally {
      setIsLoadingBoard(false);
    }
  }, [sepoliaClient, registryAddress]);

  useEffect(() => {
    void loadMyStatus();
  }, [loadMyStatus]);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard]);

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

  async function handleVerifyBinancePnL() {
    setFlowError('');
    setLastTxHash(null);
    setFailedStep(null);

    if (!isConnected || !address) {
      setFlowError('Connect your wallet first.');
      return;
    }
    if (wrongNetwork) {
      setFlowError('Switch your wallet network to Ethereum Sepolia first.');
      return;
    }
    if (!registryAddress) {
      setFlowError('VITE_REGISTRY_ADDRESS is missing or invalid in environment configuration.');
      return;
    }
    if (!appConfig.primusAppId || !appConfig.pnlTemplateId || !appConfig.ownershipTemplateId) {
      setFlowError(
        'Missing VITE_PRIMUS_APP_ID, VITE_TEMPLATE_PNL, or VITE_TEMPLATE_OWNERSHIP in environment.'
      );
      return;
    }
    if (!sepoliaClient) {
      setFlowError('Sepolia RPC client is not ready yet.');
      return;
    }

    let currentStage: 'pnl' | 'ownership' | 'submitting' = 'pnl';
    setIsRunning(true);
    setFlowStep('pnl');

    try {
      const { pnlAttestation, ownershipAttestation } = await generatePairedBinanceProofs({
        sdkRef: primusRef,
        appId: appConfig.primusAppId,
        pnlTemplateId: appConfig.pnlTemplateId,
        ownershipTemplateId: appConfig.ownershipTemplateId,
        userAddress: address,
        algoMode,
        onStep: (step, detail) => {
          currentStage = step;
          setFlowStep(step);
          setFlowStatus(detail);
        },
      });

      currentStage = 'submitting';
      setFlowStep('submitting');
      setFlowStatus('3/3 Submitting: Pre-checking proofs on Sepolia...');

      const pnlArg = toContractAttestation(pnlAttestation);
      const ownArg = toContractAttestation(ownershipAttestation);

      await withTimeout(
        sepoliaClient.simulateContract({
          address: registryAddress,
          abi: traderRegistryAbi,
          functionName: 'verifyAndRegister',
          args: [EXCHANGE_BINANCE, pnlArg, ownArg],
          account: address as Address,
        }),
        SIMULATE_TIMEOUT_MS,
        '3/3 Submitting: Timed out checking transaction simulation on Sepolia RPC.'
      );

      setFlowStatus('3/3 Submitting: Confirm the verifyAndRegister transaction in your wallet...');
      const txHash = await withTimeout(
        writeContractAsync({
          address: registryAddress,
          abi: traderRegistryAbi,
          functionName: 'verifyAndRegister',
          args: [EXCHANGE_BINANCE, pnlArg, ownArg],
          chainId: SEPOLIA_CHAIN_ID,
        }),
        WALLET_SIGN_TIMEOUT_MS,
        '3/3 Submitting: Timed out waiting for wallet transaction confirmation.'
      );

      setLastTxHash(txHash);
      setFlowStatus('3/3 Submitting: Transaction sent. Waiting for Sepolia block confirmation...');

      const receipt = await withTimeout(
        sepoliaClient.waitForTransactionReceipt({ hash: txHash }),
        RECEIPT_TIMEOUT_MS,
        '3/3 Submitting: Timed out waiting for Sepolia confirmation. Check Etherscan for tx status.'
      );

      if (receipt.status !== 'success') {
        throw new Error('Transaction reverted on Sepolia.');
      }

      setFlowStep('done');
      setFlowStatus('Verification confirmed on Sepolia! Status and leaderboard updated.');
      await Promise.all([loadMyStatus(), loadLeaderboard()]);
    } catch (err) {
      primusRef.current = null;
      setFailedStep(currentStage);
      setFlowStep('error');
      setFlowStatus('');
      setFlowError(formatRegistryError(err));
    } finally {
      setIsRunning(false);
    }
  }

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <div className="brand-title-row">
            <h1>Verified Trader Registry</h1>
            <span className="demo-pill">Sepolia Testnet Demo</span>
          </div>
          <p>
            Prove monthly Binance Spot PnL tier privately with Primus zkTLS. Exact PnL is never stored on-chain.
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

      {!registryAddress && (
        <div className="alert alert-error">
          Configuration error: <code>VITE_REGISTRY_ADDRESS</code> is missing or invalid.
        </div>
      )}

      <div className="grid-two">
        <section className="card">
          <div className="card-header">
            <h2>Verify Binance Performance</h2>
            <span className="muted">Sepolia Testnet</span>
          </div>
          <p className="muted" style={{ marginTop: 0 }}>
            Runs both Primus proofs back to back (PnL + SHA-256 Account Ownership) and submits immediately before the 15-minute expiry window closes.
          </p>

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
              disabled={!isConnected || wrongNetwork || isRunning || !registryAddress}
              onClick={handleVerifyBinancePnL}
            >
              {isRunning ? 'Verification in Progress...' : 'Verify my Binance PnL'}
            </button>
          </div>

          <div className="steps" aria-label="Verification progress">
            <div className={`step-pill ${getStepState(flowStep, failedStep, 'pnl')}`}>
              1/3 PnL proof
            </div>
            <div className={`step-pill ${getStepState(flowStep, failedStep, 'ownership')}`}>
              2/3 Ownership proof
            </div>
            <div className={`step-pill ${getStepState(flowStep, failedStep, 'submitting')}`}>
              3/3 Submitting
            </div>
          </div>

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

          {flowError && <div className="alert alert-error">{flowError}</div>}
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
            <p className="muted">Connect your wallet to inspect your Sepolia tier, expiry countdown, and soulbound badge.</p>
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
                  <div className="stat-label">Soulbound Badge</div>
                  <div className="stat-value">No Badge</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Expires On</div>
                  <div className="stat-value">—</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Time Left</div>
                  <div className="stat-value">—</div>
                </div>
              </div>
              <div className="note-box">
                No Sepolia verification recorded for <code>{shortAddress(address ?? '')}</code> yet.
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
                  <div className="stat-label">Soulbound Badge</div>
                  <div className="stat-value">
                    {myBadgeBalance > 0n
                      ? effectiveMyTier >= Tier.Bronze
                        ? 'Owned (Active)'
                        : 'Owned (Expired / None)'
                      : 'No Badge (Bronze+ required)'}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Expires On</div>
                  <div className="stat-value">{formatDateTime(myRecord.expiresAtSec)}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Countdown</div>
                  <div className="stat-value">
                    {formatCountdown(myRecord.expiresAtSec, nowSec)}
                  </div>
                </div>
              </div>

              {effectiveMyTier === Tier.None && (
                <div className="note-box">
                  {isMyRecordExpired
                    ? 'Your verification has expired and now counts as None. Re-verify to renew for another 30 days.'
                    : 'Your PnL this month is not above 0%. Your Binance account hash is linked, and a soulbound badge will mint automatically if you renew at Bronze (> 0%) or higher.'}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-header">
          <div>
            <h2>Verified Traders Leaderboard (Sepolia)</h2>
            <div className="muted">
              Indexed from <code>TraderVerified</code> events starting at block{' '}
              <code>{appConfig.registryStartBlock.toString()}</code>
            </div>
          </div>

          <div className="wallet-controls">
            <label className="muted" style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}>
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
            {isLoadingBoard
              ? 'Scanning Sepolia logs...'
              : 'No matching trader verifications found yet.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th>Tier</th>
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
              <strong>Zero API keys shared:</strong> Primus zkTLS proves your Binance monthly Spot PnL tier and a SHA-256 hash of your Binance user ID directly inside your browser extension.
            </li>
            <li>
              <strong>One-flow submission:</strong> Both proofs are generated back to back and verified in one Sepolia transaction before the 15-minute proof freshness window closes.
            </li>
            <li>
              <strong>Private tier + soulbound badge:</strong> Exact PnL is never stored on-chain. Records expire after 30 days; Bronze (&gt; 0%), Silver (&ge; 5%), and Gold (&ge; 15%) mint a non-transferable ERC-721 badge.
            </li>
          </ol>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Known limits</h2>
          </div>
          <ul className="info-list">
            <li>
              <strong>Proofs expire after 15 minutes:</strong> Both proofs must be generated in one flow and submitted immediately (max 10 minutes between PnL and ownership proofs).
            </li>
            <li>
              <strong>Single-session Primus limit:</strong> PnL and ownership proofs cannot be cryptographically tied to the same Binance account on-chain across separate HTTPS requests.
            </li>
            <li>
              <strong>Permanent wallet link:</strong> A lost wallet key keeps its Binance account hash linked forever (no admin or self-service unlink exists).
            </li>
            <li>
              <strong>Sepolia testnet demo verifier:</strong> Uses a self-deployed Sepolia <code>PrimusZKTLS</code> verifier until Primus updates its official Sepolia contract with the production signer.
            </li>
          </ul>
        </section>
      </div>

      <footer className="footer-meta">
        Sepolia Testnet Demo &middot; Registry:{' '}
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
      </footer>
    </div>
  );
}

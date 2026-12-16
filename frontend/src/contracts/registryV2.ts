import { BaseError, ContractFunctionRevertedError, type Abi } from 'viem';
import traderRegistryV2AbiJson from './TraderRegistryV2.abi.json';
import {
  EXCHANGE_BINANCE,
  exchangeName,
  shortAddress,
  Tier,
  TIER_META,
  toContractAttestation,
  type PrimusRawAttestation,
  type TierValue,
} from './registry';

export {
  EXCHANGE_BINANCE,
  exchangeName,
  shortAddress,
  Tier,
  TIER_META,
  toContractAttestation,
  type PrimusRawAttestation,
  type TierValue,
};

export const traderRegistryV2Abi = traderRegistryV2AbiJson as Abi;

export interface TierThresholdsView {
  bronze: string;
  silver: string;
  gold: string;
}

export const DEFAULT_V2_THRESHOLDS: TierThresholdsView = {
  bronze: '0',
  silver: '0.05',
  gold: '0.15',
};

export function isCustomDemoThresholds(t: TierThresholdsView): boolean {
  return (
    t.bronze !== DEFAULT_V2_THRESHOLDS.bronze ||
    t.silver !== DEFAULT_V2_THRESHOLDS.silver ||
    t.gold !== DEFAULT_V2_THRESHOLDS.gold
  );
}

export function formatThresholdPct(decimalStr: string): string {
  const num = Number(decimalStr);
  if (!Number.isFinite(num)) return decimalStr;
  const pct = num * 100;
  const rounded = Math.abs(pct) < 1e-9 ? '0' : Number(pct.toFixed(4)).toString();
  return `${rounded}%`;
}

export function isPrimusConditionNotMetError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    const s = String(err);
    return s.includes('00104') || s.includes('Verification requirements not met');
  }
  const e = err as { code?: string; message?: string };
  if (e.code === '00104') return true;
  if (typeof e.message === 'string') {
    return e.message.includes('00104') || e.message.includes('Verification requirements not met');
  }
  return false;
}

export function formatRegistryV2Error(err: unknown): string {
  if (err instanceof BaseError) {
    const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError) {
      const errorName = revertErr.data?.errorName;
      switch (errorName) {
        case 'StaleProof':
          return 'One of your proofs is older than 15 minutes. Please generate fresh proofs and submit right away.';
        case 'ProofPairWindowExceeded':
          return 'Your PnL threshold proof and KYC proof were generated more than 10 minutes apart. Please restart and finish both together.';
        case 'ProofAlreadyUsed':
          return 'This proof digest has already been used on-chain. Generate a fresh proof to update or renew.';
        case 'AccountHashAlreadyLinked':
          return 'This Binance account hash is already linked to a different wallet address.';
        case 'KycNotPassed':
          return 'Your Binance KYC check did not return a passing status (kycStatus == "1").';
        case 'InvalidKycLevel':
          return 'Returned passKycLevel is empty or longer than 32 bytes.';
        case 'InvalidClaimedTier':
          return 'Claimed tier cannot be None for verifyAndRegister; use KYC only instead.';
        case 'InvalidProofData':
          return 'Threshold proof returned unexpected data (expected "{}").';
        case 'InvalidRecipient':
          return 'Proof recipient does not match your connected wallet.';
        case 'InvalidRequestUrl':
        case 'InvalidRequestMethod':
        case 'InvalidRequestBody':
        case 'InvalidRequestHeader':
        case 'InvalidResponseResolve':
        case 'InvalidAttConditions':
          return `Attestation did not match TraderRegistryV2's expected template rules (${errorName}). Check demo thresholds or template settings.`;
        default:
          return revertErr.shortMessage || errorName || err.shortMessage;
      }
    }
    return err.shortMessage || err.message;
  }

  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const e = err as { code?: string; subCode?: string; message?: string };
    const prefix = [e.code, e.subCode].filter(Boolean).join(':');
    return [prefix ? `[${prefix}]` : '', e.message ?? JSON.stringify(err)]
      .filter(Boolean)
      .join(' ');
  }
  return String(err);
}

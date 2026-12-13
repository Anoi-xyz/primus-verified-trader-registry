import {
  BaseError,
  ContractFunctionRevertedError,
  getAddress,
  keccak256,
  toBytes,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import traderRegistryAbiJson from './TraderRegistry.abi.json';

export const traderRegistryAbi = traderRegistryAbiJson as Abi;

export const EXCHANGE_BINANCE: Hex = keccak256(toBytes('BINANCE'));

export const Tier = {
  None: 0,
  Bronze: 1,
  Silver: 2,
  Gold: 3,
} as const;

export type TierValue = (typeof Tier)[keyof typeof Tier];

export const TIER_META: Record<
  TierValue,
  { label: string; badgeText: string; summary: string }
> = {
  [Tier.None]: {
    label: 'None',
    badgeText: 'No Badge',
    summary: 'PnL <= 0% (or unverified / expired)',
  },
  [Tier.Bronze]: {
    label: 'Bronze',
    badgeText: 'Bronze Badge',
    summary: 'Monthly Spot PnL > 0% and < 5%',
  },
  [Tier.Silver]: {
    label: 'Silver',
    badgeText: 'Silver Badge',
    summary: 'Monthly Spot PnL >= 5% and < 15%',
  },
  [Tier.Gold]: {
    label: 'Gold',
    badgeText: 'Gold Badge',
    summary: 'Monthly Spot PnL >= 15%',
  },
};

export interface PrimusRawAttestation {
  recipient: string;
  request: {
    url: string;
    header?: string;
    method: string;
    body?: string;
  };
  reponseResolve: Array<{
    keyName: string;
    parseType?: string;
    parsePath: string;
  }>;
  data: string;
  attConditions: string;
  timestamp: number | string | bigint;
  additionParams?: string;
  attestors: Array<{
    attestorAddr: string;
    url: string;
  }>;
  signatures: string[];
}

export interface ContractAttestation {
  recipient: Address;
  request: {
    url: string;
    header: string;
    method: string;
    body: string;
  };
  reponseResolve: Array<{
    keyName: string;
    parseType: string;
    parsePath: string;
  }>;
  data: string;
  attConditions: string;
  timestamp: bigint;
  additionParams: string;
  attestors: Array<{
    attestorAddr: Address;
    url: string;
  }>;
  signatures: Hex[];
}

export function toContractAttestation(raw: PrimusRawAttestation): ContractAttestation {
  return {
    recipient: getAddress(raw.recipient),
    request: {
      url: raw.request.url,
      header: raw.request.header ?? '',
      method: raw.request.method,
      body: raw.request.body ?? '',
    },
    reponseResolve: raw.reponseResolve.map((r) => ({
      keyName: r.keyName,
      parseType: r.parseType ?? '',
      parsePath: r.parsePath,
    })),
    data: raw.data,
    attConditions: raw.attConditions,
    timestamp: BigInt(raw.timestamp),
    additionParams: raw.additionParams ?? '',
    attestors: raw.attestors.map((a) => ({
      attestorAddr: getAddress(a.attestorAddr),
      url: a.url,
    })),
    signatures: raw.signatures as Hex[],
  };
}

export function shortAddress(address: string): string {
  if (address.length < 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function exchangeName(exchangeId: Hex): string {
  if (exchangeId.toLowerCase() === EXCHANGE_BINANCE.toLowerCase()) {
    return 'Binance';
  }
  return `${exchangeId.slice(0, 10)}...`;
}

export function formatRegistryError(err: unknown): string {
  if (err instanceof BaseError) {
    const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError) {
      const errorName = revertErr.data?.errorName;
      switch (errorName) {
        case 'StaleProof':
          return 'One of your proofs is older than 15 minutes. Please generate and submit both proofs again in one continuous flow.';
        case 'ProofPairWindowExceeded':
          return 'PnL and Ownership proofs were generated more than 10 minutes apart. Please restart the flow and finish both steps promptly.';
        case 'ProofAlreadyUsed':
          return 'This proof has already been submitted on-chain. Generate a fresh pair of proofs to renew.';
        case 'AccountHashAlreadyLinked':
          return 'This Binance account hash is already linked to a different wallet address.';
        case 'InvalidRecipient':
          return 'Proof recipient does not match your connected wallet.';
        case 'InvalidRequestUrl':
        case 'InvalidRequestMethod':
        case 'InvalidRequestBody':
        case 'InvalidRequestHeader':
        case 'InvalidResponseResolve':
        case 'InvalidAttConditions':
          return `Attestation did not match the expected Binance template format (${errorName}). Ensure you are using the latest templates with SHA256 enabled.`;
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
    return [prefix ? `[${prefix}]` : '', e.message ?? JSON.stringify(err)].filter(Boolean).join(' ');
  }
  return String(err);
}

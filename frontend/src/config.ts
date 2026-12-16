import { isAddress, type Address } from 'viem';

const DEFAULT_START_BLOCK_V1 = 12325153n;
const DEFAULT_START_BLOCK_V2 = 12338650n;

export const SEPOLIA_CHAIN_ID = 11155111;
export const SEPOLIA_EXPLORER_BASE = 'https://sepolia.etherscan.io';

export const SEPOLIA_FALLBACK_RPCS: readonly string[] = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://1rpc.io/sepolia',
  'https://sepolia.drpc.org',
];

function parseAddress(raw: string | undefined): Address | null {
  const trimmed = raw?.trim();
  if (!trimmed || !isAddress(trimmed)) return null;
  return trimmed;
}

function parseStartBlock(raw: string | undefined, fallbackValue: bigint): bigint {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallbackValue;
  return BigInt(trimmed);
}

export const appConfig = {
  registryAddress: parseAddress(import.meta.env.VITE_REGISTRY_ADDRESS),
  registryStartBlock: parseStartBlock(
    import.meta.env.VITE_REGISTRY_START_BLOCK,
    DEFAULT_START_BLOCK_V1
  ),
  registryAddressV2: parseAddress(import.meta.env.VITE_REGISTRY_ADDRESS_V2),
  registryV2StartBlock: parseStartBlock(
    import.meta.env.VITE_REGISTRY_V2_START_BLOCK,
    DEFAULT_START_BLOCK_V2
  ),
  primusAppId: import.meta.env.VITE_PRIMUS_APP_ID?.trim() || '',
  pnlTemplateId: import.meta.env.VITE_TEMPLATE_PNL?.trim() || '',
  ownershipTemplateId: import.meta.env.VITE_TEMPLATE_OWNERSHIP?.trim() || '',
  kycBinanceTemplateId: import.meta.env.VITE_TEMPLATE_KYC_BINANCE?.trim() || '',
  customSepoliaRpcUrl: import.meta.env.VITE_SEPOLIA_RPC_URL?.trim() || '',
} as const;

export function getSepoliaRpcUrls(): string[] {
  const urls: string[] = [];
  if (appConfig.customSepoliaRpcUrl) {
    urls.push(appConfig.customSepoliaRpcUrl);
  }
  for (const url of SEPOLIA_FALLBACK_RPCS) {
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

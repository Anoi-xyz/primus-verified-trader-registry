import { parseAbiItem, type Address, type Hex, type PublicClient } from 'viem';
import type { TierValue } from '../contracts/registry';

const TRADER_VERIFIED_V2_EVENT = parseAbiItem(
  'event TraderVerifiedV2(address indexed trader, bytes32 indexed exchangeId, uint8 tier, bytes32 indexed accountHash, bool kycPassed, string kycLevel, uint64 expiresAt)'
);

const DEFAULT_CHUNK_SIZE = 25_000n;
const MIN_CHUNK_SIZE = 2_000n;

export interface LeaderboardEntryV2 {
  trader: Address;
  exchangeId: Hex;
  tier: TierValue;
  accountHash: Hex;
  kycPassed: boolean;
  kycLevel: string;
  verifiedAtSec: number;
  expiresAtSec: number;
  blockNumber: bigint;
  txHash: Hex;
}

export async function fetchLeaderboardEntriesV2(params: {
  publicClient: PublicClient;
  registryAddress: Address;
  startBlock: bigint;
}): Promise<LeaderboardEntryV2[]> {
  const { publicClient, registryAddress, startBlock } = params;
  const latestBlock = await publicClient.getBlockNumber();
  if (latestBlock < startBlock) return [];

  const allLogs: Array<{
    args: {
      trader?: Address;
      exchangeId?: Hex;
      tier?: number;
      accountHash?: Hex;
      kycPassed?: boolean;
      kycLevel?: string;
      expiresAt?: bigint;
    };
    blockNumber: bigint | null;
    logIndex: number | null;
    transactionHash: Hex | null;
  }> = [];

  let cursor = startBlock;
  let chunkSize = DEFAULT_CHUNK_SIZE;

  while (cursor <= latestBlock) {
    const end = cursor + chunkSize - 1n < latestBlock ? cursor + chunkSize - 1n : latestBlock;
    try {
      const chunkLogs = await publicClient.getLogs({
        address: registryAddress,
        event: TRADER_VERIFIED_V2_EVENT,
        fromBlock: cursor,
        toBlock: end,
      });
      allLogs.push(...chunkLogs);
      cursor = end + 1n;
    } catch (err) {
      if (chunkSize > MIN_CHUNK_SIZE) {
        chunkSize = chunkSize / 2n;
        if (chunkSize < MIN_CHUNK_SIZE) chunkSize = MIN_CHUNK_SIZE;
        continue;
      }
      throw err;
    }
  }

  // Keep only the latest TraderVerifiedV2 event per trader wallet.
  const latestByTrader = new Map<
    string,
    {
      trader: Address;
      exchangeId: Hex;
      tier: TierValue;
      accountHash: Hex;
      kycPassed: boolean;
      kycLevel: string;
      expiresAtSec: number;
      blockNumber: bigint;
      logIndex: number;
      txHash: Hex;
    }
  >();

  for (const log of allLogs) {
    const trader = log.args.trader;
    const exchangeId = log.args.exchangeId;
    const tierRaw = log.args.tier;
    const accountHash = log.args.accountHash;
    const kycPassed = log.args.kycPassed;
    const kycLevel = log.args.kycLevel;
    const expiresAt = log.args.expiresAt;
    if (
      !trader ||
      !exchangeId ||
      tierRaw === undefined ||
      !accountHash ||
      kycPassed === undefined ||
      kycLevel === undefined ||
      expiresAt === undefined ||
      log.blockNumber === null ||
      !log.transactionHash
    ) {
      continue;
    }

    const key = trader.toLowerCase();
    const logIdx = log.logIndex ?? 0;
    const prev = latestByTrader.get(key);
    if (
      !prev ||
      log.blockNumber > prev.blockNumber ||
      (log.blockNumber === prev.blockNumber && logIdx > prev.logIndex)
    ) {
      latestByTrader.set(key, {
        trader,
        exchangeId,
        tier: tierRaw as TierValue,
        accountHash,
        kycPassed,
        kycLevel,
        expiresAtSec: Number(expiresAt),
        blockNumber: log.blockNumber,
        logIndex: logIdx,
        txHash: log.transactionHash,
      });
    }
  }

  const deduped = Array.from(latestByTrader.values());
  const uniqueBlocks = Array.from(new Set(deduped.map((item) => item.blockNumber)));
  const blockTimestamps = new Map<bigint, number>();

  await Promise.all(
    uniqueBlocks.map(async (bn) => {
      const blk = await publicClient.getBlock({ blockNumber: bn });
      blockTimestamps.set(bn, Number(blk.timestamp));
    })
  );

  return deduped
    .map((item) => ({
      trader: item.trader,
      exchangeId: item.exchangeId,
      tier: item.tier,
      accountHash: item.accountHash,
      kycPassed: item.kycPassed,
      kycLevel: item.kycLevel,
      verifiedAtSec: blockTimestamps.get(item.blockNumber) ?? item.expiresAtSec,
      expiresAtSec: item.expiresAtSec,
      blockNumber: item.blockNumber,
      txHash: item.txHash,
    }))
    .sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      return b.verifiedAtSec - a.verifiedAtSec;
    });
}

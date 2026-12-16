import hre from 'hardhat';
import {
  ContractFactory,
  FetchRequest,
  JsonRpcProvider,
  Wallet,
  formatEther,
  getCreateAddress,
} from 'ethers';

const SEPOLIA_CHAIN_ID = 11155111n;
const SEPOLIA_VERIFIER = '0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915';

const MAX_ATTEMPTS = 4;
const RPC_TIMEOUT_MS = 30_000;
const RECEIPT_TIMEOUT_MS = 120_000;

function getRpcPool(): string[] {
  const urls: string[] = [];
  const custom = process.env.SEPOLIA_RPC_URL?.trim();
  if (custom) urls.push(custom);
  for (const fallbackUrl of [
    'https://ethereum-sepolia-rpc.publicnode.com',
    'https://1rpc.io/sepolia',
    'https://sepolia.drpc.org',
  ]) {
    if (!urls.includes(fallbackUrl)) urls.push(fallbackUrl);
  }
  return urls;
}

function makeProvider(rpcUrl: string): JsonRpcProvider {
  const req = new FetchRequest(rpcUrl);
  req.timeout = RPC_TIMEOUT_MS;
  return new JsonRpcProvider(req, Number(SEPOLIA_CHAIN_ID), { staticNetwork: true });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetries<T>(
  label: string,
  rpcPool: string[],
  fn: (provider: JsonRpcProvider, rpcUrl: string, attempt: number) => Promise<T>
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const rpcUrl = rpcPool[(attempt - 1) % rpcPool.length];
    const provider = makeProvider(rpcUrl);
    try {
      const network = await provider.getNetwork();
      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error(
          `Refusing non-Sepolia RPC: expected chainId ${SEPOLIA_CHAIN_ID}, got ${network.chainId}`
        );
      }
      return await fn(provider, rpcUrl, attempt);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[${label}] attempt ${attempt}/${MAX_ATTEMPTS} via ${rpcUrl} failed: ${msg}`);
      if (attempt < MAX_ATTEMPTS) {
        await sleep(2_000 * attempt);
      }
    } finally {
      provider.destroy();
    }
  }
  throw lastErr;
}

async function main(): Promise<void> {
  // Refuse any Hardhat network other than Sepolia (11155111).
  if (
    hre.network.name !== 'sepolia' ||
    BigInt(hre.network.config.chainId ?? 0) !== SEPOLIA_CHAIN_ID
  ) {
    throw new Error(
      `Refusing deploy: only Sepolia (chainId ${SEPOLIA_CHAIN_ID}) is allowed, got network=${hre.network.name} chainId=${hre.network.config.chainId}`
    );
  }

  const rawKey = process.env.DEPLOYER_PRIVATE_KEY?.trim();
  if (!rawKey) {
    throw new Error('Missing DEPLOYER_PRIVATE_KEY in .env (use a fresh Sepolia-only test wallet).');
  }
  const normalizedKey = rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`;
  const deployerAddress = new Wallet(normalizedKey).address;
  const rpcPool = getRpcPool();

  console.log('Network: Sepolia (chainId 11155111)');
  console.log('Deployer / initialOwner:', deployerAddress);
  console.log('Primus verifier:', SEPOLIA_VERIFIER);
  console.log('RPC pool:', rpcPool.join(', '));

  // 1. Pre-flight: confirm verifier contract exists and deployer has Sepolia ETH.
  await withRetries('pre-flight check', rpcPool, async (provider, rpcUrl) => {
    const [verifierCode, balance] = await Promise.all([
      provider.getCode(SEPOLIA_VERIFIER),
      provider.getBalance(deployerAddress),
    ]);
    console.log(`[pre-flight] via ${rpcUrl}: balance=${formatEther(balance)} ETH`);
    if (verifierCode === '0x') {
      throw new Error(`No contract code found at verifier ${SEPOLIA_VERIFIER} on Sepolia.`);
    }
    if (balance === 0n) {
      throw new Error('Deployer has 0 Sepolia ETH. Fund the test wallet before deploying.');
    }
  });

  // 2. Broadcast deployment tx once (retry only if send fails; track hash so we never double-deploy).
  const artifact = await hre.artifacts.readArtifact('TraderRegistryV2');
  let sentTxHash: string | null = null;
  let predictedAddress: string | null = null;

  await withRetries('send deploy tx', rpcPool, async (provider, rpcUrl) => {
    if (sentTxHash) return;
    const wallet = new Wallet(normalizedKey, provider);
    const nonce = await provider.getTransactionCount(deployerAddress, 'pending');
    predictedAddress = getCreateAddress({ from: deployerAddress, nonce });

    const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
    const deployTx = await factory.getDeployTransaction(SEPOLIA_VERIFIER, deployerAddress);
    const tx = await wallet.sendTransaction(deployTx);
    sentTxHash = tx.hash;
    console.log(`[deploy] broadcast via ${rpcUrl}: tx=${sentTxHash}`);
  });

  if (!sentTxHash) {
    throw new Error('Failed to broadcast TraderRegistryV2 deployment transaction.');
  }

  // 3. Wait for confirmation across fallback RPCs.
  const receipt = await withRetries('waitForTransaction', rpcPool, async (provider, rpcUrl) => {
    const r = await provider.waitForTransaction(sentTxHash!, 1, RECEIPT_TIMEOUT_MS);
    if (!r) {
      throw new Error(`Timed out waiting for tx ${sentTxHash} on ${rpcUrl}`);
    }
    if (r.status !== 1) {
      throw new Error(`Deployment tx ${sentTxHash} reverted (status=${r.status})`);
    }
    console.log(`[deploy] confirmed via ${rpcUrl} in block ${r.blockNumber}`);
    return r;
  });

  const deployedAddress = receipt.contractAddress ?? predictedAddress;
  if (!deployedAddress) {
    throw new Error(`Deployment confirmed (${sentTxHash}), but contractAddress was empty.`);
  }

  console.log('\n=== Deployment Summary ===');
  console.log('TraderRegistryV2 deployed at:', deployedAddress);
  console.log('Transaction hash:', receipt.hash);
  console.log('Verifier:', SEPOLIA_VERIFIER);
  console.log('Owner:', deployerAddress);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

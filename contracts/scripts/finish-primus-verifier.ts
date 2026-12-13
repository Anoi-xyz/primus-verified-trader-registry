import 'hardhat';
import { Contract, FetchRequest, JsonRpcProvider, Wallet, ZeroAddress } from 'ethers';

const SEPOLIA_CHAIN_ID = 11155111n;
const VERIFIER_ADDRESS = '0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915';
const EXPECTED_DEPLOYER = '0xc54cc2CE2A1312A80eAafA0e056179Bc913a0c0E';
const PRIMUS_PRODUCTION_ATTESTOR = '0x5Ed3176045F68617B0958a61ac1868875C98C14d';
const PRIMUS_ATTESTOR_URL = 'https://primuslabs.xyz/';

const MAX_ATTEMPTS = 4;
const RPC_TIMEOUT_MS = 30_000;
const RECEIPT_TIMEOUT_MS = 90_000;

const PRIMUS_ZKTLS_ABI = [
  'function owner() view returns (address)',
  'function _attestors(uint256 index) view returns (address attestorAddr, string url)',
  'function _attestorsMapping(address addr) view returns (address attestorAddr, string url)',
  'function setAttestor((address attestorAddr, string url) attestor) external',
  'function removeAttestor(address attestorAddr) external',
];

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

function isArrayBoundsRevert(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string; data?: string } | null)?.code;
  const data = (err as { data?: string } | null)?.data;
  return (
    code === 'CALL_EXCEPTION' &&
    (msg.includes('0x4e487b71') ||
      (typeof data === 'string' && (data.startsWith('0x4e487b71') || data === '0x')) ||
      msg.includes('out-of-bounds') ||
      msg.includes('missing revert data') ||
      msg.includes('require(false)'))
  );
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetries<T>(
  label: string,
  rpcPool: string[],
  fn: (provider: JsonRpcProvider, rpcUrl: string, attempt: number) => Promise<T>,
  shouldStopEarly?: (err: unknown) => boolean
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const rpcUrl = rpcPool[(attempt - 1) % rpcPool.length];
    const provider = makeProvider(rpcUrl);
    try {
      const network = await provider.getNetwork();
      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error(`Expected Sepolia (${SEPOLIA_CHAIN_ID}), got ${network.chainId}`);
      }
      return await fn(provider, rpcUrl, attempt);
    } catch (err) {
      if (shouldStopEarly?.(err)) {
        throw err;
      }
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

async function isAttestorRegistered(
  rpcPool: string[],
  target: string
): Promise<{ registered: boolean; url: string }> {
  return withRetries(`check _attestorsMapping(${target})`, rpcPool, async (provider) => {
    const contract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
    const [storedAddr, storedUrl] = (await contract._attestorsMapping(target)) as [string, string];
    return {
      registered: storedAddr.toLowerCase() !== ZeroAddress,
      url: storedUrl,
    };
  });
}

async function readFullAttestorList(
  rpcPool: string[]
): Promise<Array<{ attestorAddr: string; url: string }>> {
  const list: Array<{ attestorAddr: string; url: string }> = [];
  for (let i = 0; i < 50; i++) {
    try {
      const entry = await withRetries(
        `read _attestors(${i})`,
        rpcPool,
        async (provider) => {
          const contract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
          const [attestorAddr, url] = (await contract._attestors(i)) as [string, string];
          return { attestorAddr, url };
        },
        isArrayBoundsRevert
      );
      list.push(entry);
    } catch (err) {
      if (isArrayBoundsRevert(err)) {
        break;
      }
      throw err;
    }
  }
  return list;
}

async function main(): Promise<void> {
  const rawKey = process.env.DEPLOYER_PRIVATE_KEY?.trim();
  if (!rawKey) {
    throw new Error('Missing DEPLOYER_PRIVATE_KEY in .env (fresh Sepolia test wallet).');
  }
  const normalizedKey = rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`;
  const signerAddress = new Wallet(normalizedKey).address;

  if (signerAddress.toLowerCase() !== EXPECTED_DEPLOYER.toLowerCase()) {
    throw new Error(
      `Signer address ${signerAddress} does not match expected deployer ${EXPECTED_DEPLOYER}.`
    );
  }

  const rpcPool = getRpcPool();
  console.log('Target PrimusZKTLS (Sepolia):', VERIFIER_ADDRESS);
  console.log('Expected deployer/owner:', EXPECTED_DEPLOYER);
  console.log('Fallback RPC pool:', rpcPool.join(', '));

  // 1. Confirm owner() equals deployer
  const currentOwner = await withRetries('read owner()', rpcPool, async (provider, rpcUrl) => {
    const contract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
    const ownerAddr = (await contract.owner()) as string;
    console.log(`[owner()] via ${rpcUrl}:`, ownerAddr);
    return ownerAddr;
  });

  if (currentOwner.toLowerCase() !== EXPECTED_DEPLOYER.toLowerCase()) {
    throw new Error(`Contract owner ${currentOwner} != expected deployer ${EXPECTED_DEPLOYER}.`);
  }

  // 2. If 0x5Ed3... isn't in _attestorsMapping, call setAttestor
  const prodStatus = await isAttestorRegistered(rpcPool, PRIMUS_PRODUCTION_ATTESTOR);
  if (prodStatus.registered) {
    console.log(
      `Primus production attestor ${PRIMUS_PRODUCTION_ATTESTOR} is already registered (url=${JSON.stringify(prodStatus.url)}). Skipping setAttestor.`
    );
  } else {
    console.log(`Registering Primus production attestor ${PRIMUS_PRODUCTION_ATTESTOR}...`);
    await withRetries('setAttestor', rpcPool, async (provider, rpcUrl) => {
      // Re-check state at start of attempt so retries never duplicate work
      const checkContract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
      const [already] = (await checkContract._attestorsMapping(PRIMUS_PRODUCTION_ATTESTOR)) as [
        string,
        string,
      ];
      if (already.toLowerCase() !== ZeroAddress) {
        console.log(`Already registered on-chain (confirmed via ${rpcUrl}).`);
        return;
      }

      const wallet = new Wallet(normalizedKey, provider);
      const writable = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, wallet);
      const tx = await writable.setAttestor({
        attestorAddr: PRIMUS_PRODUCTION_ATTESTOR,
        url: PRIMUS_ATTESTOR_URL,
      });
      console.log(`[setAttestor] sent via ${rpcUrl}: tx=${tx.hash}`);
      const receipt = await provider.waitForTransaction(tx.hash, 1, RECEIPT_TIMEOUT_MS);
      if (!receipt || receipt.status !== 1) {
        throw new Error(`setAttestor tx ${tx.hash} failed or timed out`);
      }
      console.log(`[setAttestor] confirmed in block ${receipt.blockNumber}`);
    });
  }

  // 3. If deployer is still in the attestor list, call removeAttestor
  const deployerInMapping = await isAttestorRegistered(rpcPool, EXPECTED_DEPLOYER);
  const currentList = await readFullAttestorList(rpcPool);
  const deployerInList = currentList.some(
    (item) => item.attestorAddr.toLowerCase() === EXPECTED_DEPLOYER.toLowerCase()
  );

  if (!deployerInMapping.registered && !deployerInList) {
    console.log(`Deployer ${EXPECTED_DEPLOYER} is already absent from attestors. Skipping removeAttestor.`);
  } else {
    console.log(`Removing deployer ${EXPECTED_DEPLOYER} from attestor list...`);
    await withRetries('removeAttestor', rpcPool, async (provider, rpcUrl) => {
      const checkContract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
      const [stillThere] = (await checkContract._attestorsMapping(EXPECTED_DEPLOYER)) as [
        string,
        string,
      ];
      if (stillThere.toLowerCase() === ZeroAddress) {
        console.log(`Deployer already removed on-chain (confirmed via ${rpcUrl}).`);
        return;
      }

      const wallet = new Wallet(normalizedKey, provider);
      const writable = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, wallet);
      const tx = await writable.removeAttestor(EXPECTED_DEPLOYER);
      console.log(`[removeAttestor] sent via ${rpcUrl}: tx=${tx.hash}`);
      const receipt = await provider.waitForTransaction(tx.hash, 1, RECEIPT_TIMEOUT_MS);
      if (!receipt || receipt.status !== 1) {
        throw new Error(`removeAttestor tx ${tx.hash} failed or timed out`);
      }
      console.log(`[removeAttestor] confirmed in block ${receipt.blockNumber}`);
    });
  }

  // 4. Final verification printout
  const finalOwner = await withRetries('final owner()', rpcPool, async (provider) => {
    const contract = new Contract(VERIFIER_ADDRESS, PRIMUS_ZKTLS_ABI, provider);
    return (await contract.owner()) as string;
  });
  const finalAttestors = await readFullAttestorList(rpcPool);

  console.log('\n=== Final Verifier State ===');
  console.log('owner():', finalOwner);
  console.log(`_attestors (count=${finalAttestors.length}):`);
  finalAttestors.forEach((a, idx) => {
    console.log(`  [${idx}] ${a.attestorAddr} (url=${JSON.stringify(a.url)})`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

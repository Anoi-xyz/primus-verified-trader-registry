import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodePacked,
  http,
  keccak256,
  parseAbi,
  recoverAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { sepolia } from 'viem/chains';

const DEFAULT_SEPOLIA_PRIMUS_ZKTLS: Address = '0x3760aB354507a29a9F5c65A66C74353fd86393FA';
const SDK_PROD_ATTESTOR: Address = '0x5Ed3176045F68617B0958a61ac1868875C98C14d';
const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';

const PRIMUS_ABI = parseAbi([
  'struct AttNetworkRequest { string url; string header; string method; string body; }',
  'struct AttNetworkResponseResolve { string keyName; string parseType; string parsePath; }',
  'struct Attestor { address attestorAddr; string url; }',
  'struct Attestation { address recipient; AttNetworkRequest request; AttNetworkResponseResolve[] reponseResolve; string data; string attConditions; uint64 timestamp; string additionParams; Attestor[] attestors; bytes[] signatures; }',
  'function verifyAttestation(Attestation attestation) external view',
  'function encodeAttestation(Attestation attestation) external pure returns (bytes32)',
  'function _attestors(uint256) external view returns (address attestorAddr, string url)',
  'function _attestorsMapping(address) external view returns (address attestorAddr, string url)',
]);

interface AttestationJson {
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
  timestamp: number | string | bigint;
  additionParams: string;
  attestors: Array<{
    attestorAddr: Address;
    url: string;
  }>;
  signatures: Hex[];
}

function encodeAttestationLocal(att: AttestationJson): Hex {
  const reqHash = keccak256(
    encodePacked(
      ['string', 'string', 'string', 'string'],
      [att.request.url, att.request.header, att.request.method, att.request.body]
    )
  );

  let respPacked: Hex = '0x';
  for (const r of att.reponseResolve) {
    respPacked = encodePacked(
      ['bytes', 'string', 'string', 'string'],
      [respPacked, r.keyName, r.parseType, r.parsePath]
    );
  }
  const respHash = keccak256(respPacked);

  const encoded = encodePacked(
    ['address', 'bytes32', 'bytes32', 'string', 'string', 'uint64', 'string'],
    [
      att.recipient,
      reqHash,
      respHash,
      att.data,
      att.attConditions,
      BigInt(att.timestamp),
      att.additionParams,
    ]
  );
  return keccak256(encoded);
}

function summarizeAttestationShape(att: AttestationJson): void {
  console.log('=== Attestation Shape Summary ===');
  console.log('recipient:', att.recipient);
  console.log('request.method:', JSON.stringify(att.request.method));
  console.log('request.url:', JSON.stringify(att.request.url));
  console.log('request.header length:', att.request.header.length);
  console.log('request.body length:', att.request.body.length);
  console.log('reponseResolve:', JSON.stringify(att.reponseResolve, null, 2));

  try {
    const parsedData = JSON.parse(att.data) as Record<string, unknown>;
    console.log('data keys:', Object.keys(parsedData));
  } catch {
    console.log('data (non-JSON):', att.data);
  }

  console.log('attConditions:', JSON.stringify(att.attConditions));
  console.log('additionParams:', JSON.stringify(att.additionParams));

  const tsNum = Number(att.timestamp);
  const unitHint = tsNum > 1e12 ? 'milliseconds (Unix ms)' : 'seconds (Unix s)';
  console.log('timestamp:', att.timestamp, `-> ${unitHint}`);
  console.log('attestors:', JSON.stringify(att.attestors));
  console.log('signatures.length:', att.signatures.length);
  console.log('');
}

function isContractRevert(err: unknown): string | null {
  if (err instanceof BaseError) {
    const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError) {
      return revertErr.reason || revertErr.shortMessage;
    }
    if (
      err.message.includes('execution reverted') ||
      err.shortMessage.includes('reverted') ||
      err.message.includes('panic')
    ) {
      return err.shortMessage || err.message;
    }
  }
  return null;
}

async function callAcrossRpcs<T>(
  label: string,
  clients: Array<{ url: string; client: PublicClient }>,
  fn: (client: PublicClient) => Promise<T>
): Promise<{ rpcUrl: string; value: T }> {
  let lastErr: unknown;
  for (const { url, client } of clients) {
    try {
      const value = await fn(client);
      console.log(`[${label}] answered by RPC: ${url}`);
      return { rpcUrl: url, value };
    } catch (err) {
      const revertReason = isContractRevert(err);
      if (revertReason !== null) {
        console.log(`[${label}] answered (reverted) by RPC: ${url}`);
        throw err;
      }
      console.warn(`[${label}] RPC ${url} failed (trying next): ${err instanceof Error ? err.message : String(err)}`);
      lastErr = err;
    }
  }
  throw lastErr;
}

async function main(): Promise<void> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..');
  const rootEnvPath = path.join(repoRoot, '.env');

  if (fs.existsSync(rootEnvPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(rootEnvPath);
  }

  const fixturesDir = path.join(repoRoot, 'contracts', 'test', 'fixtures');
  const rawArg = process.argv[2];
  let inputPath: string;
  if (rawArg) {
    const candidates = [
      path.resolve(process.cwd(), rawArg),
      path.resolve(repoRoot, rawArg),
      path.join(fixturesDir, rawArg),
    ];
    inputPath = candidates.find((p) => fs.existsSync(p)) ?? candidates[1];
  } else {
    const defaultCandidates = [
      path.join(fixturesDir, 'pnl-attestation.json'),
      path.join(__dirname, 'pnl-attestation.json'),
    ];
    inputPath = defaultCandidates.find((p) => fs.existsSync(p)) ?? defaultCandidates[0];
  }

  if (!fs.existsSync(inputPath)) {
    console.error(`Attestation file not found: ${inputPath}`);
    console.error('Run the frontend spike first and click "Get PnL proof" to generate it.');
    process.exit(1);
  }

  const raw = fs.readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, '');
  const att = JSON.parse(raw) as AttestationJson;

  summarizeAttestationShape(att);

  const digest = encodeAttestationLocal(att);
  console.log('=== Signature & Sepolia Verification ===');

  let recoveredSigner: Address | null = null;
  if (att.signatures.length > 0 && att.signatures[0]) {
    recoveredSigner = await recoverAddress({
      hash: digest,
      signature: att.signatures[0],
    });
    console.log('Recovered signer:', recoveredSigner);
  } else {
    console.log('Recovered signer: (no signatures present)');
  }

  const verifierAddress = (process.env.SEPOLIA_PRIMUS_VERIFIER?.trim() ||
    DEFAULT_SEPOLIA_PRIMUS_ZKTLS) as Address;
  const customRpc = process.env.SEPOLIA_RPC_URL?.trim();
  const rpcUrls = customRpc
    ? [customRpc]
    : ['https://ethereum-sepolia-rpc.publicnode.com', 'https://1rpc.io/sepolia'];
  console.log('Sepolia RPC pool:', rpcUrls.join(', '));
  console.log('Sepolia PrimusZKTLS:', verifierAddress);

  const clients = rpcUrls.map((url) => ({
    url,
    client: createPublicClient({
      chain: sepolia,
      transport: http(url, { timeout: 10_000, retryCount: 0 }),
    }),
  }));

  const contractAtt = {
    recipient: att.recipient,
    request: att.request,
    reponseResolve: att.reponseResolve,
    data: att.data,
    attConditions: att.attConditions,
    timestamp: BigInt(att.timestamp),
    additionParams: att.additionParams,
    attestors: att.attestors,
    signatures: att.signatures,
  };

  console.log('');
  console.log('--- 1. Digest Comparison ---');
  console.log('Local    encodeAttestation digest:', digest);
  try {
    const { value: onChainDigest } = await callAcrossRpcs('encodeAttestation', clients, (c) =>
      c.readContract({
        address: verifierAddress,
        abi: PRIMUS_ABI,
        functionName: 'encodeAttestation',
        args: [contractAtt],
      })
    );
    console.log('On-chain encodeAttestation digest:', onChainDigest);
    console.log('Digest match:', onChainDigest.toLowerCase() === digest.toLowerCase());
  } catch (err) {
    console.warn('Could not read encodeAttestation on-chain:', err);
  }

  console.log('');
  console.log('--- 2. Attestor Registry Inspection ---');
  try {
    const { value: [sdkAddr, sdkUrl] } = await callAcrossRpcs(
      `_attestorsMapping(${SDK_PROD_ATTESTOR})`,
      clients,
      (c) =>
        c.readContract({
          address: verifierAddress,
          abi: PRIMUS_ABI,
          functionName: '_attestorsMapping',
          args: [SDK_PROD_ATTESTOR],
        })
    );
    console.log(
      `Is ${SDK_PROD_ATTESTOR} in _attestorsMapping:`,
      sdkAddr.toLowerCase() !== ZERO_ADDRESS,
      `(stored: ${sdkAddr}, url: ${JSON.stringify(sdkUrl)})`
    );
  } catch (err) {
    console.warn(`Could not query _attestorsMapping(${SDK_PROD_ATTESTOR}):`, err);
  }

  if (recoveredSigner) {
    try {
      const { value: [recAddr, recUrl] } = await callAcrossRpcs(
        `_attestorsMapping(recovered=${recoveredSigner})`,
        clients,
        (c) =>
          c.readContract({
            address: verifierAddress,
            abi: PRIMUS_ABI,
            functionName: '_attestorsMapping',
            args: [recoveredSigner!],
          })
      );
      console.log(
        `Is recovered signer (${recoveredSigner}) in _attestorsMapping:`,
        recAddr.toLowerCase() !== ZERO_ADDRESS,
        `(stored: ${recAddr}, url: ${JSON.stringify(recUrl)})`
      );
    } catch (err) {
      console.warn('Could not query _attestorsMapping for recovered signer:', err);
    }
  }

  console.log('Full _attestors array on Sepolia:');
  for (let i = 0; i < 20; i++) {
    try {
      const { value: [addr, url] } = await callAcrossRpcs(`_attestors(${i})`, clients, (c) =>
        c.readContract({
          address: verifierAddress,
          abi: PRIMUS_ABI,
          functionName: '_attestors',
          args: [BigInt(i)],
        })
      );
      console.log(`  _attestors[${i}]: addr=${addr}, url=${JSON.stringify(url)}`);
    } catch (err) {
      const rev = isContractRevert(err);
      if (rev !== null) {
        console.log(`  (end of _attestors array at length ${i})`);
        break;
      }
      console.warn(`  Error reading _attestors[${i}]:`, err);
      break;
    }
  }

  console.log('');
  console.log('--- 3. verifyAttestation(attestation) eth_call ---');
  try {
    await callAcrossRpcs('verifyAttestation', clients, (c) =>
      c.readContract({
        address: verifierAddress,
        abi: PRIMUS_ABI,
        functionName: 'verifyAttestation',
        args: [contractAtt],
      })
    );
    console.log('verifyAttestation result: PASS');
  } catch (err) {
    let reason = err instanceof Error ? err.message : String(err);
    if (err instanceof BaseError) {
      const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
      if (revertErr instanceof ContractFunctionRevertedError) {
        reason = revertErr.reason || revertErr.shortMessage;
      } else {
        reason = err.shortMessage || reason;
      }
    }
    console.log('verifyAttestation result: REVERT ->', reason);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

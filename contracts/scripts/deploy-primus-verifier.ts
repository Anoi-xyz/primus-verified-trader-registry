import { ethers } from 'hardhat';

const SEPOLIA_CHAIN_ID = 11155111n;
const PRIMUS_PRODUCTION_ATTESTOR = '0x5Ed3176045F68617B0958a61ac1868875C98C14d';
const PRIMUS_ATTESTOR_URL = 'https://primuslabs.xyz/';

async function main(): Promise<void> {
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(
      `Refusing to deploy: expected Sepolia (chainId ${SEPOLIA_CHAIN_ID}), got chainId ${network.chainId}`
    );
  }

  if (!process.env.DEPLOYER_PRIVATE_KEY?.trim()) {
    throw new Error('Missing DEPLOYER_PRIVATE_KEY in .env (use a fresh Sepolia-only test wallet).');
  }

  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log('Network: Sepolia (chainId 11155111)');
  console.log('Deployer (fresh test wallet):', deployer.address);
  console.log('Deployer Sepolia ETH balance:', ethers.formatEther(balance));

  if (balance === 0n) {
    throw new Error('Deployer has 0 Sepolia ETH. Fund the fresh test wallet with Sepolia faucet ETH first.');
  }

  // 1. Deploy PrimusZKTLS standalone from @primuslabs/zktls-contracts@0.1.0
  const PrimusZKTLS = await ethers.getContractFactory('PrimusZKTLS');
  const verifier = await PrimusZKTLS.deploy();
  await verifier.waitForDeployment();
  const verifierAddress = await verifier.getAddress();
  console.log('PrimusZKTLS deployed at:', verifierAddress);

  // 2. Initialize: sets deployer as owner() AND registers deployer as default attestor[0]
  const initTx = await verifier.initialize(deployer.address);
  await initTx.wait();
  console.log('Initialized owner:', await verifier.owner());

  // 3. Register Primus live production attestor (0x5Ed3...)
  const setTx = await verifier.setAttestor({
    attestorAddr: PRIMUS_PRODUCTION_ATTESTOR,
    url: PRIMUS_ATTESTOR_URL,
  });
  await setTx.wait();
  console.log('Added Primus production attestor:', PRIMUS_PRODUCTION_ATTESTOR);

  // 4. Remove deployer from _attestors so only Primus's production attestor is trusted
  const rmTx = await verifier.removeAttestor(deployer.address);
  await rmTx.wait();
  console.log('Removed deployer from _attestors:', deployer.address);

  const attestor0 = await verifier._attestors(0);
  console.log('Final _attestors[0]:', attestor0.attestorAddr, attestor0.url);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

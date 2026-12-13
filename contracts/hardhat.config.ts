import fs from 'node:fs';
import path from 'node:path';
import '@nomicfoundation/hardhat-toolbox';
import { subtask, type HardhatUserConfig } from 'hardhat/config';
import { TASK_COMPILE_SOLIDITY_GET_SOURCE_NAMES } from 'hardhat/builtin-tasks/task-names';

const rootEnvPath = path.resolve(__dirname, '..', '.env');

if (fs.existsSync(rootEnvPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(rootEnvPath);
}

// Compile official @primuslabs/zktls-contracts directly via sourceNames without writing custom .sol files yet.
subtask(TASK_COMPILE_SOLIDITY_GET_SOURCE_NAMES).setAction(async (_args, _hre, runSuper) => {
  const names = (await runSuper()) as string[];
  const primusSourceName = '@primuslabs/zktls-contracts/src/PrimusZKTLS.sol';
  if (!names.includes(primusSourceName)) {
    names.push(primusSourceName);
  }
  return names;
});

const rawKey = process.env.DEPLOYER_PRIVATE_KEY?.trim() || '';
const deployerAccounts = rawKey
  ? [rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`]
  : [];

const sepoliaRpcUrl =
  process.env.SEPOLIA_RPC_URL?.trim() || 'https://ethereum-sepolia-rpc.publicnode.com';

const config: HardhatUserConfig = {
  solidity: {
    version: '0.8.24',
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
      evmVersion: 'cancun',
    },
  },
  // Sepolia only — mainnet is intentionally omitted.
  networks: {
    sepolia: {
      url: sepoliaRpcUrl,
      chainId: 11155111,
      accounts: deployerAccounts,
    },
  },
};

export default config;

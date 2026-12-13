import { fallback, http, createConfig } from 'wagmi';
import { sepolia } from 'wagmi/chains';
import { injected } from 'wagmi/connectors';
import { getSepoliaRpcUrls } from './config';

const sepoliaTransports = getSepoliaRpcUrls().map((url) =>
  http(url, {
    timeout: 20_000,
    retryCount: 1,
  })
);

// Sepolia only — mainnet and other chains are intentionally omitted.
export const wagmiConfig = createConfig({
  chains: [sepolia],
  connectors: [injected()],
  transports: {
    [sepolia.id]: fallback(sepoliaTransports, { rank: false }),
  },
});

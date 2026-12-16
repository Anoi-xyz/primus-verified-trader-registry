import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { wagmiConfig } from './wagmi';
import './styles.css';
import SpikePage from './SpikePage';

const queryClient = new QueryClient();

export default function SpikeShell() {
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <SpikePage />
      </QueryClientProvider>
    </WagmiProvider>
  );
}

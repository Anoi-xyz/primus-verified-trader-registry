import { StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { wagmiConfig } from './wagmi';
import './styles.css';
import App from './App';

const queryClient = new QueryClient();

async function renderApp() {
  let RootComponent: ComponentType = App;

  // Guarded by import.meta.env.DEV so Vite drops SpikePage from production builds completely.
  if (
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    (window.location.search.includes('spike') || window.location.pathname === '/spike')
  ) {
    const spikeModule = await import('./SpikePage');
    RootComponent = spikeModule.default;
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
        <QueryClientProvider client={queryClient}>
          <RootComponent />
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>
  );
}

void renderApp();

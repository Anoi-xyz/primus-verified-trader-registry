import { lazy, StrictMode, Suspense, useEffect, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import LandingPage from './pages/LandingPage';

const LazyAppShell = lazy(() => import('./AppShell'));

function isAppRoute(hash: string): boolean {
  return hash === '#/app' || hash.startsWith('#/app/') || hash.startsWith('#/app?');
}

function RootRouter() {
  const [hash, setHash] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.hash : ''
  );

  useEffect(() => {
    const onHashChange = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (isAppRoute(hash)) {
    return (
      <Suspense fallback={null}>
        <LazyAppShell />
      </Suspense>
    );
  }

  return <LandingPage />;
}

async function renderApp() {
  let RootComponent: ComponentType = RootRouter;

  // Guarded by import.meta.env.DEV so Vite drops SpikePage from production builds completely.
  if (
    import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    (window.location.search.includes('spike') || window.location.pathname === '/spike')
  ) {
    const spikeModule = await import('./SpikeShell');
    RootComponent = spikeModule.default;
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <RootComponent />
    </StrictMode>
  );
}

void renderApp();

/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_PRIMUS_APP_ID?: string;
  readonly VITE_TEMPLATE_PNL?: string;
  readonly VITE_TEMPLATE_OWNERSHIP?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_REGISTRY_START_BLOCK?: string;
  readonly VITE_SEPOLIA_RPC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

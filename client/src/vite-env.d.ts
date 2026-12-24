/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "ws" for the online (Cloudflare) build; unset for the local/LAN build */
  readonly VITE_TRANSPORT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

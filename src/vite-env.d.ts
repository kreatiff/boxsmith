/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SHARE_ENDPOINT?: string;
  readonly VITE_CLOUD_ENABLED?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}

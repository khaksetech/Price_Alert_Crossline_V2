/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_BINANCE_REST?: string;
  readonly VITE_BINANCE_STREAM?: string;
  readonly VITE_BINANCE_FUTURES_REST?: string;
  readonly VITE_BINANCE_FUTURES_STREAM?: string;
}

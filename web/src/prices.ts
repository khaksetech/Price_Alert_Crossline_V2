import { useSyncExternalStore } from 'react';
import { loadTickers, openStream } from './binance';
import { getState, subscribe } from './store';

/** Last price and 24-hour change of the coins on screen. */
interface Quote {
  last: number;
  change: number;
}

let quotes: Record<string, Quote> = {};
let watching = '';
let stop: () => void = () => {};
let paint = 0;
const listeners = new Set<() => void>();

function publish(symbol: string, quote: Quote): void {
  quotes = { ...quotes, [symbol]: quote };
  // Many updates arrive together. Repaint once per frame.
  paint ||= requestAnimationFrame(() => {
    paint = 0;
    listeners.forEach((listener) => listener());
  });
}

function sync(): void {
  const { symbol, watchlist, drawings } = getState();
  const armed = drawings.filter((d) => d.alert?.status === 'active').map((d) => d.symbol);
  const wanted = [...new Set([symbol, ...watchlist, ...armed])].sort();
  if (wanted.join() === watching) return;
  watching = wanted.join();
  stop();
  loadTickers(wanted)
    .then((rows) => rows.forEach((r) => publish(r.symbol, r)))
    .catch(() => {}); // the live stream fills them in
  stop = openStream(
    wanted.map((s) => `${s.toLowerCase()}@miniTicker`),
    {
      onMessage: ({ e, s, c, o }) => {
        if (e === '24hrMiniTicker') publish(s, { last: +c, change: (+c / +o - 1) * 100 });
      },
    },
  );
}

export function startPrices(): void {
  sync();
  subscribe(sync);
}

export function useQuote(symbol: string): Quote | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => quotes[symbol],
  );
}

import { useSyncExternalStore } from 'react';
import { loadTickers, openStream } from './binance';
import { onSide, plainName, sideOf, type Side } from './format';
import { getState, subscribe } from './store';

/** Last price and 24-hour change of the coins on screen. */
interface Quote {
  last: number;
  change: number;
  /** Traded in 24 hours, in USDT (or whatever the coin is priced in). */
  volume: number;
}

let quotes: Record<string, Quote> = {};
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

/** Watches the coins of one market. Restarts only when that market's list changes. */
function watcher(side: Side): (symbols: string[]) => void {
  let watching = '';
  let stop = () => {};
  return (symbols) => {
    if (symbols.join() === watching) return;
    watching = symbols.join();
    stop();
    stop = () => {};
    if (!symbols.length) return;
    let heard = 0;
    const ask = () =>
      loadTickers(symbols, side)
        .then((rows) => rows.forEach((r) => publish(r.symbol, r)))
        .catch(() => {}); // the live stream fills them in
    void ask();
    // Some networks block live prices but allow normal requests. Then ask now and then.
    const backup = setInterval(() => {
      if (!document.hidden && Date.now() - heard > 15_000) void ask();
    }, 15_000);
    const close = openStream(
      side,
      symbols.map((s) => `${plainName(s).toLowerCase()}@miniTicker`),
      {
        onMessage: ({ e, s, c, o, q }) => {
          if (e !== '24hrMiniTicker') return;
          heard = Date.now();
          publish(onSide(s, side), { last: +c, change: (+c / +o - 1) * 100, volume: +q });
        },
      },
    );
    stop = () => {
      clearInterval(backup);
      close();
    };
  };
}

const watchSpot = watcher('spot');
const watchFutures = watcher('futures');

function sync(): void {
  const { symbol, priceCoin, watchlist, drawings } = getState();
  const armed = drawings.filter((d) => d.alert?.status === 'active').map((d) => d.symbol);
  const wanted = [...new Set([symbol, ...(priceCoin ? [priceCoin] : []), ...watchlist, ...armed])].sort();
  watchSpot(wanted.filter((s) => sideOf(s) === 'spot'));
  watchFutures(wanted.filter((s) => sideOf(s) === 'futures'));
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

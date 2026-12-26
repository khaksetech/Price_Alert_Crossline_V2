import { useEffect, useState } from 'react';
import { levelOf, VOLUME_PART, type BigTrade } from '../chart/bigTrades';
import type { ChartController } from '../chart/controller';
import { coinName, money, pair, plainName, price } from '../format';
import { useQuote } from '../prices';
import { getState, setState, useStore } from '../store';
import { Icon } from './icons';

/** The size from which a trade is marked: typed by the person, or 24-hour volume ÷ 10,000. */
function useBigSize(symbol: string): { size: number; own: number | undefined; volume: number } {
  const own = useStore((s) => s.bigSizes[symbol]);
  const volume = useQuote(symbol)?.volume || 0;
  return { size: own ?? volume / VOLUME_PART, own, volume };
}

/** Starts and stops the live marks. */
export function useBigTrades(chart: ChartController | null, symbol: string): void {
  const on = useStore((s) => s.bigTrades);
  const { size } = useBigSize(symbol);
  useEffect(() => {
    chart?.followTrades(on ? symbol : null);
    return () => chart?.followTrades(null);
  }, [chart, symbol, on]);
  useEffect(() => chart?.setTradeSize(size), [chart, symbol, on, size]);
}

function setOwn(symbol: string, size: number | null): void {
  const { [symbol]: _, ...others } = getState().bigSizes;
  setState({ bigSizes: size ? { ...others, [symbol]: size } : others });
}

function Settings({ symbol, onClose }: { symbol: string; onClose: () => void }) {
  const { size, own, volume } = useBigSize(symbol);
  const [mine, setMine] = useState(own !== undefined);
  const [typed, setTyped] = useState(own ? own.toLocaleString('en-US') : '');
  const amount = Number(typed.replace(/[,\s$]/g, ''));
  const wrong = mine && typed !== '' && !(amount > 0 && amount < 1e15);
  const auto = volume / VOLUME_PART;

  const type = (text: string) => {
    setTyped(text);
    const value = Number(text.replace(/[,\s$]/g, ''));
    setOwn(symbol, value > 0 && value < 1e15 ? value : null);
  };

  return (
    <div className="big-settings" role="dialog" aria-label="Big trades">
      <header>
        <h3>Big trades</h3>
        <button aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="segmented" role="group" aria-label="Size of a big trade">
        <button
          aria-pressed={!mine}
          onClick={() => {
            setMine(false);
            setOwn(symbol, null);
          }}
        >
          Auto
        </button>
        <button
          aria-pressed={mine}
          onClick={() => {
            setMine(true);
            type(typed || String(Math.round(auto) || ''));
          }}
        >
          My amount
        </button>
      </div>
      {mine ? (
        <label>
          Mark trades from, for {coinName(symbol)} ({pair(plainName(symbol))[1]})
          <input className="mono" inputMode="decimal" autoComplete="off" value={typed} aria-invalid={wrong} onChange={(e) => type(e.target.value)} placeholder={String(Math.round(auto))} />
          {wrong && <span className="wrong">Type a number, like 50,000</span>}
        </label>
      ) : (
        <p>{volume ? `24h volume ${money(volume, symbol)} ÷ 10,000 = ${money(auto, symbol)}` : 'Loading the 24h volume'}</p>
      )}
      <ul>
        <li>
          <i className="size-1" /> Big <span>from {size ? money(size, symbol) : ''}</span>
        </li>
        <li>
          <i className="size-2" /> Very big <span>from {size ? money(size * 5, symbol) : ''}</span>
        </li>
        <li>
          <i className="size-3" /> Huge <span>from {size ? money(size * 20, symbol) : ''}</span>
        </li>
      </ul>
      <p>
        <b className="up">Green</b> is a buy, <b className="down">red</b> is a sell. Marks start when you open the chart.
      </p>
      <button
        className="button secondary small"
        onClick={() => {
          setState({ bigTrades: false });
          onClose();
        }}
      >
        Turn off
      </button>
    </div>
  );
}

/** The small label on the chart, and the settings that open from it. */
export function BigTradesPanel({ symbol, open, setOpen }: { symbol: string; open: boolean; setOpen: (open: boolean) => void }) {
  const on = useStore((s) => s.bigTrades);
  const { size } = useBigSize(symbol);
  if (!on) return null;
  if (open) return <Settings key={symbol} symbol={symbol} onClose={() => setOpen(false)} />;
  return (
    <button className="big-chip" onClick={() => setOpen(true)} title="Change the size">
      <Icon name="bubbles" size={13} /> Big trades {size ? `from ${money(size, symbol)}` : ''}
    </button>
  );
}

export function TradeCard({ found, symbol, digits }: { found: { trade: BigTrade; x: number; y: number }; symbol: string; digits: number }) {
  const { size } = useBigSize(symbol);
  const { trade, x, y } = found;
  const below = y < 110;
  return (
    <div
      className={`trade-card ${trade.buy ? 'buy' : 'sell'}`}
      role="status"
      style={{ left: `clamp(8px, ${Math.round(x) - 90}px, calc(100% - 256px))`, ...(below ? { top: y + 22 } : { bottom: `calc(100% - ${Math.round(y) - 22}px)` }) }}
    >
      <strong>
        {levelOf(trade.value, size).name} {trade.buy ? 'buy' : 'sell'} {money(trade.value, symbol, false)}
      </strong>
      <span>
        {trade.amount.toLocaleString('en-US', { maximumFractionDigits: trade.amount < 1000 ? 4 : 0 })} {pair(symbol)[0]} at {price(trade.price, digits)}
      </span>
      <span>{new Date(trade.time).toLocaleTimeString()}</span>
    </div>
  );
}

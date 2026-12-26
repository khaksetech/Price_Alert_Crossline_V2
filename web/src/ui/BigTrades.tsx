import { useEffect, useState } from 'react';
import { levelOf, VOLUME_PART } from '../chart/bigTrades';
import type { ChartController, Mark } from '../chart/controller';
import { coinName, money, pair, plainName, price, when } from '../format';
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
  const circles = useStore((s) => s.circles) && on;
  const diamonds = useStore((s) => s.diamonds) && on;
  const { size } = useBigSize(symbol);
  useEffect(() => {
    chart?.followTrades(circles ? symbol : null);
    return () => chart?.followTrades(null);
  }, [chart, symbol, circles]);
  useEffect(() => chart?.setTradeSize(size), [chart, symbol, circles, size]);
  useEffect(() => {
    chart?.followMinutes(diamonds ? symbol : null);
    return () => chart?.followMinutes(null);
  }, [chart, symbol, diamonds]);
}

function setOwn(symbol: string, size: number | null): void {
  const { [symbol]: _, ...others } = getState().bigSizes;
  setState({ bigSizes: size ? { ...others, [symbol]: size } : others });
}

function Settings({ symbol, onClose }: { symbol: string; onClose: () => void }) {
  const { size, own, volume } = useBigSize(symbol);
  const circles = useStore((s) => s.circles);
  const diamonds = useStore((s) => s.diamonds);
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
      <label className="choice">
        <input type="checkbox" checked={diamonds} onChange={(e) => setState({ diamonds: e.target.checked })} />
        <span>
          <b>Diamonds</b> The strongest minutes of the past 3 days. Many orders added up.
        </span>
      </label>
      <label className="choice">
        <input type="checkbox" checked={circles} onChange={(e) => setState({ circles: e.target.checked })} />
        <span>
          <b>Circles</b> Single big trades, live from when you open the chart.
        </span>
      </label>
      {circles && (
        <>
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
        </>
      )}
      <p>
        <b className="up">Green</b> is buying, <b className="down">red</b> is selling.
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
  const circles = useStore((s) => s.circles);
  const { size } = useBigSize(symbol);
  if (!on) return null;
  if (open) return <Settings key={symbol} symbol={symbol} onClose={() => setOpen(false)} />;
  return (
    <button className="big-chip" onClick={() => setOpen(true)} title="Change the size">
      <Icon name="bubbles" size={13} /> {circles ? `Big trades${size ? ` from ${money(size, symbol)}` : ''}` : 'Strong minutes'}
    </button>
  );
}

/** What a mark means, shown while the pointer is on it. */
export function MarkCard({ mark, symbol, digits }: { mark: Mark; symbol: string; digits: number }) {
  const { size } = useBigSize(symbol);
  const { x, y } = mark;
  const buy = 'trade' in mark ? mark.trade.buy : mark.buy;
  const place = y < 130 ? { top: y + 22 } : { bottom: `calc(100% - ${Math.round(y) - 22}px)` };
  return (
    <div className={`trade-card ${buy ? 'buy' : 'sell'}`} role="status" style={{ left: `clamp(8px, ${Math.round(x) - 90}px, calc(100% - 256px))`, ...place }}>
      {'trade' in mark ? (
        <>
          <strong>
            {levelOf(mark.trade.value, size).name} {buy ? 'buy' : 'sell'} {money(mark.trade.value, symbol, false)}
          </strong>
          <span>
            {mark.trade.amount.toLocaleString('en-US', { maximumFractionDigits: mark.trade.amount < 1000 ? 4 : 0 })} {pair(symbol)[0]} at{' '}
            {price(mark.trade.price, digits)}
          </span>
          <span>{new Date(mark.trade.time).toLocaleTimeString()}</span>
        </>
      ) : (
        <StrongMinutes minutes={mark.minutes} buy={mark.buy} symbol={symbol} />
      )}
    </div>
  );
}

function StrongMinutes({ minutes, buy, symbol }: { minutes: { time: number; bought: number; sold: number }[]; buy: boolean; symbol: string }) {
  const gap = (m: { bought: number; sold: number }) => Math.abs(m.bought - m.sold);
  const top = minutes.reduce((a, b) => (gap(b) > gap(a) ? b : a));
  return (
    <>
      <strong>
        Strong {buy ? 'buying' : 'selling'} {money(gap(top), symbol)}
      </strong>
      <span>
        Bought {money(top.bought, symbol)}, sold {money(top.sold, symbol)}
      </span>
      <span>In 1 minute, {when(top.time)}</span>
      {minutes.length > 1 && <span>{minutes.length} strong minutes in this candle</span>}
    </>
  );
}

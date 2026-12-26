import { useEffect, useRef, useState } from 'react';
import { clock, untilClose } from '../bars';
import type { BigTrade } from '../chart/bigTrades';
import { ChartController, type ChartColors, type Tool } from '../chart/controller';
import { coinName, isPriceAlert, pair, percent, price, sideOf } from '../format';
import type { Line } from '../line';
import { useQuote } from '../prices';
import { saveDrawing, serverTime } from '../server';
import { getState, LIGHT_INKS, setState, useStore } from '../store';
import { INTERVALS, type Bar, type IntervalName } from '../types';
import { BigTradesPanel, TradeCard, useBigTrades } from './BigTrades';
import { deleteLine } from './confirm';
import { Icon, type IconName } from './icons';
import { LineBar } from './LineBar';
import { needAccount, switchSide, togglePanel } from './nav';
import { SideTabs } from './SideTabs';
import { SidePanel } from './SidePanel';

function readColors(): ChartColors {
  const css = getComputedStyle(document.documentElement);
  const get = (name: string) => css.getPropertyValue(`--${name}`).trim();
  return {
    background: get('chart'),
    grid: get('grid'),
    text: get('axis'),
    up: get('up'),
    down: get('down'),
    volumeUp: get('volume-up'),
    volumeDown: get('volume-down'),
    price: get('price-line'),
    cross: get('cross'),
    label: get('cross-label'),
    alert: get('accent-fill'),
    onAlert: get('on-accent'),
    onLine: get('on-line'),
    inks: getState().theme === 'light' ? LIGHT_INKS : {},
  };
}

const TOOLS: { tool: Tool; icon: IconName; label: string }[] = [
  { tool: 'cursor', icon: 'cursor', label: 'Select and move' },
  { tool: 'trend', icon: 'extend', label: 'Trend line' },
  { tool: 'segment', icon: 'trend', label: 'Fixed trend line' },
  { tool: 'horizontal', icon: 'horizontal', label: 'Horizontal line' },
];

const HELP: Record<Tool, string> = {
  cursor: 'Drag to scroll, use the wheel or pinch to zoom. Click a line to change it.',
  trend: 'Click the first point, then the second. The line keeps going to the right.',
  segment: 'Click the first point, then the second. The line stops at both points.',
  horizontal: 'Click the price for your line. Press Esc to stop.',
};

function Countdown({ open, interval }: { open: number; interval: IntervalName }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <small>
      {interval} closes in {clock(untilClose(open, interval, serverTime()))}
    </small>
  );
}

function drawn(line: Line): void {
  const { symbol, color } = getState();
  const id = crypto.randomUUID();
  saveDrawing({ ...line, id, symbol, color, alert: null });
  setState({ selected: id, tool: 'cursor' });
}

function changed(id: string, line: Line): void {
  const drawing = getState().drawings.find((d) => d.id === id);
  if (!drawing) return;
  const { kind, t1, p1, t2, p2, extend } = line;
  saveDrawing({ ...drawing, kind, t1, p1, t2, p2, extend });
}

export function ChartView() {
  const box = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<ChartController | null>(null);
  const [bar, setBar] = useState<{ bar: Bar | null; digits: number }>({ bar: null, digits: 2 });
  const [latest, setLatest] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const symbol = useStore((s) => s.symbol);
  const interval = useStore((s) => s.interval);
  const tool = useStore((s) => s.tool);
  const magnet = useStore((s) => s.magnet);
  const theme = useStore((s) => s.theme);
  const color = useStore((s) => s.color);
  const drawings = useStore((s) => s.drawings);
  const selected = useStore((s) => s.selected);
  const focus = useStore((s) => s.focus);
  const panel = useStore((s) => s.panel);
  const saving = useStore((s) => s.saving);
  const quote = useQuote(symbol);
  const bigTrades = useStore((s) => s.bigTrades);
  const [sizing, setSizing] = useState(false);
  const [trade, setTrade] = useState<{ trade: BigTrade; x: number; y: number } | null>(null);
  const [base, quoteCoin] = pair(symbol);

  useEffect(() => {
    const controller = new ChartController(box.current!, readColors(), {
      onDrawn: drawn,
      onChanged: changed,
      onSelect: (id) => setState({ selected: id }),
      onBar: (value, digits) => setBar({ bar: value, digits }),
      onLatest: setLatest,
      onState: setStatus,
      onTrade: setTrade,
    });
    setChart(controller);
    return () => {
      controller.destroy();
      setState({ tool: 'cursor' });
    };
  }, []);

  useEffect(() => chart?.setSymbol(symbol, interval), [chart, symbol, interval]);
  useBigTrades(chart, symbol);
  useEffect(() => chart?.setTool(tool), [chart, tool]);
  useEffect(() => chart?.setMagnet(magnet), [chart, magnet]);
  useEffect(() => chart?.setColor(color), [chart, color]);
  useEffect(() => chart?.setColors(readColors()), [chart, theme]);
  useEffect(
    () => chart?.setDrawings(
        // A price alert is on the chart while it is on, or when it was opened from a list.
        drawings.filter((d) => d.symbol === symbol && (!isPriceAlert(d) || d.alert?.status === 'active' || d.id === selected)),
        selected,
        saving,
      ),
    [chart, drawings, symbol, selected, saving],
  );
  useEffect(() => {
    if (!chart || status !== 'ready' || focus?.symbol !== symbol) return;
    chart.goTo(focus.time);
    setState({ focus: null });
  }, [chart, status, focus, symbol]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, dialog')) return;
      const { selected, drawings: all } = getState();
      const line = all.find((d) => d.id === selected);
      if (e.key === 'Escape') setState({ tool: 'cursor', selected: null });
      if ((e.key === 'Delete' || e.key === 'Backspace') && line) deleteLine(line);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const line = drawings.find((d) => d.id === selected && d.symbol === symbol);
  const shown = bar.bar;

  return (
    <div className="chart-page">
      <section className="chart-header">
        <button className="pair-button" onClick={() => setState({ dialog: 'symbols' })} aria-label={`${symbol}. Change coin`}>
          <span className="coin-mark">{base.slice(0, 1)}</span>
          <strong>{base}</strong>
          <span>{quoteCoin.replace(' Futures', '')}</span>
          <Icon name="search" size={15} />
        </button>
        <SideTabs side={sideOf(symbol)} onChange={switchSide} />
        <div className="chart-quote">
          <strong>{quote ? price(quote.last, bar.digits) : ''}</strong>
          {quote && <span className={quote.change < 0 ? 'down' : 'up'}>{percent(quote.change)}</span>}
          {latest > 0 && <Countdown open={latest} interval={interval} />}
        </div>
      </section>

      <section className="chart-card">
        <div className="chart-toolbar">
          <nav className="segmented timeframes" aria-label="Timeframe">
            {INTERVALS.map((name) => (
              <button key={name} aria-pressed={name === interval} onClick={() => setState({ interval: name })}>
                {name}
              </button>
            ))}
          </nav>
          <div className="segmented draw-tools" role="group" aria-label="Drawing tools">
            {TOOLS.map((t) => (
              <button
                key={t.tool}
                title={t.label}
                aria-label={t.label}
                aria-pressed={tool === t.tool}
                onClick={() => {
                  if (t.tool === 'cursor' || !needAccount()) setState({ tool: t.tool, selected: null });
                }}
              >
                <Icon name={t.icon} />
              </button>
            ))}
            <button title="Snap to candle prices" aria-label="Snap to candle prices" aria-pressed={magnet} onClick={() => setState({ magnet: !magnet })}>
              <Icon name="magnet" />
            </button>
            <button
              title="Big trades"
              aria-label="Big trades"
              aria-pressed={bigTrades}
              onClick={() => {
                setSizing(!bigTrades || !sizing);
                setState({ bigTrades: true });
              }}
            >
              <Icon name="bubbles" />
            </button>
            <button
              className="panel-toggle"
              title="Side panel"
              aria-label="Side panel"
              aria-pressed={panel !== null}
              onClick={() => togglePanel(panel ? null : 'watchlist')}
            >
              <Icon name="panel" />
            </button>
          </div>
        </div>

        <div className="ohlc-strip">
          {shown && (
            <>
              <span>
                O <b>{price(shown.open, bar.digits)}</b>
              </span>
              <span>
                H <b>{price(shown.high, bar.digits)}</b>
              </span>
              <span>
                L <b>{price(shown.low, bar.digits)}</b>
              </span>
              <span>
                C <b className={shown.close >= shown.open ? 'up' : 'down'}>{price(shown.close, bar.digits)}</b>
              </span>
              <span>
                Vol <b>{shown.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}</b>
              </span>
            </>
          )}
        </div>

        <div className="chart-area">
          <div ref={box} className="chart-box" />
          <BigTradesPanel symbol={symbol} open={sizing} setOpen={setSizing} />
          {trade && bigTrades && <TradeCard found={trade} symbol={symbol} digits={bar.digits} />}
          {status === 'loading' && <div className="chart-overlay">Loading Binance candles</div>}
          {status === 'error' && (
            <div className="chart-overlay">
              <p>Prices for {coinName(symbol)} did not load. Check your connection, then try again.</p>
              <button className="button" onClick={() => chart?.setSymbol(symbol, interval)}>
                Try again
              </button>
            </div>
          )}
        </div>

        <footer className="chart-foot">
          {line && tool === 'cursor' ? (
            <LineBar key={line.id} line={line} digits={bar.digits} />
          ) : (
            <p className={tool === 'cursor' ? '' : 'drawing'}>{HELP[tool]}</p>
          )}
        </footer>
      </section>
      <SidePanel />
    </div>
  );
}

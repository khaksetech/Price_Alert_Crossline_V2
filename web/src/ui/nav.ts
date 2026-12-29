import { isBox } from '../line';
import { findTwin } from '../binance';
import { coinName, sideOf, type Side } from '../format';
import { markSeen } from '../server';
import { getState, setState, toast, type View } from '../store';
import type { Drawing, HitEvent } from '../types';

export function go(view: View): void {
  setState({ view, menu: false });
  if (view === 'logs') markSeen();
}

export function openCoin(symbol: string): void {
  setState({ symbol, selected: null, view: 'chart', menu: false, dialog: null });
}

/** A coin was chosen in the coin list. Where it goes depends on the page that asked. */
export function pickCoin(symbol: string): void {
  if (getState().view === 'price') setState({ priceCoin: symbol, dialog: null });
  else openCoin(symbol);
}

export function openLine(line: Drawing): void {
  // A shape has a place in time, so scroll to it.
  const focus = isBox(line) ? { symbol: line.symbol, time: (line.t1 + line.t2) / 2 } : null;
  setState({ symbol: line.symbol, selected: line.id, view: 'chart', focus });
}

export function openHit(event: HitEvent): void {
  const exists = getState().drawings.some((d) => d.id === event.drawingId);
  setState({
    symbol: event.symbol,
    selected: exists ? event.drawingId : null,
    focus: { symbol: event.symbol, time: event.hitAt },
    view: 'chart',
  });
}

export function togglePanel(panel: 'watchlist' | 'alerts' | null): void {
  setState({ panel });
  if (panel === 'alerts') markSeen();
}

/** Drawing needs an account, because lines are saved to it. */
export function needAccount(): boolean {
  if (getState().signedIn) return false;
  setState({ dialog: 'account' });
  return true;
}

/** The Spot and Futures tabs: the same coin on the other market. */
export async function switchSide(side: Side): Promise<void> {
  const { symbol } = getState();
  if (sideOf(symbol) === side) return;
  const place = side === 'futures' ? 'Binance Futures' : 'Binance Spot';
  try {
    const twin = await findTwin(symbol);
    if (getState().symbol !== symbol) return; // another coin was chosen meanwhile
    if (twin) setState({ symbol: twin, selected: null, tool: 'cursor' });
    else toast({ tone: 'info', title: `${coinName(symbol).replace(' Futures', '')} is not on ${place}` });
  } catch {
    toast({ tone: 'error', title: `${place} did not answer`, detail: 'Check your connection, then try again.' });
  }
}

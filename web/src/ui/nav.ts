import { markSeen } from '../server';
import { getState, setState, type View } from '../store';
import type { Drawing, HitEvent } from '../types';

export function go(view: View): void {
  setState({ view, menu: false });
  if (view === 'logs') markSeen();
}

export function openCoin(symbol: string): void {
  setState({ symbol, selected: null, view: 'chart', menu: false, dialog: null });
}

export function openLine(line: Drawing): void {
  setState({ symbol: line.symbol, selected: line.id, view: 'chart' });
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

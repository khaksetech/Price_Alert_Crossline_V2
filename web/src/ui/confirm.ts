import { coinName, lineName, price } from '../format';
import { levelNow } from '../line';
import { clearEvents, removeDrawing } from '../server';
import { getState, setState } from '../store';
import type { Drawing } from '../types';

/** Everything that deletes goes through here, so nothing disappears by accident. */

export function deleteLine(line: Drawing): void {
  const watched = line.alert?.status === 'active';
  setState({
    confirm: {
      title: 'Delete this line?',
      text: `${coinName(line.symbol)} ${lineName(line.kind, line.extend).toLowerCase()} at ${price(levelNow(line))}. ${
        watched ? 'Its alert is on and will be deleted too.' : 'You cannot undo this.'
      }`,
      yes: 'Yes, delete',
      run: () => removeDrawing(line.id),
    },
  });
}

export function removeCoin(symbol: string): void {
  setState({
    confirm: {
      title: `Remove ${coinName(symbol)}?`,
      text: 'It leaves your watchlist. Your lines and alerts on this coin stay.',
      yes: 'Yes, remove',
      run: () => setState({ watchlist: getState().watchlist.filter((s) => s !== symbol) }),
    },
  });
}

export function clearHistory(): void {
  setState({
    confirm: {
      title: 'Clear alert history?',
      text: 'All past hits are deleted from the database for good. Your lines and active alerts stay.',
      yes: 'Yes, clear',
      run: clearEvents,
    },
  });
}

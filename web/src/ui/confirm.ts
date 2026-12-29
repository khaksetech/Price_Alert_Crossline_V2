import { boxText, coinName, isPriceAlert, lineName, price } from '../format';
import { isBox, levelNow } from '../line';
import { clearEvents, removeDrawing, setCoin, telegramStop } from '../server';
import { setState, toast } from '../store';
import type { Drawing } from '../types';

/** Everything that deletes goes through here, so nothing disappears by accident. */

export function deleteLine(line: Drawing): void {
  const watched = line.alert?.status === 'active';
  setState({
    confirm: {
      title: isPriceAlert(line) ? 'Delete this price alert?' : isBox(line) ? `Delete this ${lineName(line).toLowerCase()}?` : 'Delete this line?',
      text: `${coinName(line.symbol)} ${lineName(line).toLowerCase()} ${isPriceAlert(line) || isBox(line) ? '' : 'at '}${isBox(line) ? boxText(line) : price(levelNow(line))}. ${
        !watched ? 'You cannot undo this.' : isPriceAlert(line) ? 'It is on now.' : 'Its alert is on and will be deleted too.'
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
      run: () => setCoin(symbol, false),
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

export function stopTelegram(ownBot: boolean): void {
  setState({
    confirm: {
      title: 'Stop Telegram messages?',
      text: ownBot ? 'The bot token and the ID are deleted from your account. Your alerts stay on.' : 'Your alerts stay on, but only this website shows them.',
      yes: 'Yes, stop',
      run: () => void telegramStop().catch((error: Error) => toast({ title: `Telegram is still on. ${error.message}`, tone: 'error' })),
    },
  });
}

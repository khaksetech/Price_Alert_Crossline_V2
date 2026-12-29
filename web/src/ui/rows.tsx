import { boxText, coinName, isPriceAlert, lineName, pair, percent, price, sideOf, swatchOf, when } from '../format';
import { hasEnded, isBox, levelNow } from '../line';
import { useQuote } from '../prices';
import { hitTitle, lateBy, removeAlert, setAlert } from '../server';
import { setState, useStore } from '../store';
import type { Drawing, HitEvent } from '../types';
import { deleteLine, removeCoin } from './confirm';
import { Icon } from './icons';
import { openCoin, openHit, openLine } from './nav';

const tone = (change: number) => (change < 0 ? 'down' : 'up');

export function CoinRow({ symbol }: { symbol: string }) {
  const quote = useQuote(symbol);
  const current = useStore((s) => s.symbol === symbol);
  const [base, quoteCoin] = pair(symbol);
  return (
    <li className={`row${current ? ' current' : ''}`}>
      <button className="row-open" onClick={() => openCoin(symbol)}>
        <span className="coin-mark">{base.slice(0, 1)}</span>
        <span className="row-copy">
          <strong>{base}</strong>
          <small>{quoteCoin}</small>
        </span>
        <span className="row-price">
          <strong>{quote ? price(quote.last) : ''}</strong>
          {quote && <small className={tone(quote.change)}>{percent(quote.change)}</small>}
        </span>
      </button>
      <button
        className="row-remove"
        aria-label={`Remove ${coinName(symbol)} from the watchlist`}
        title="Remove"
        onClick={() => removeCoin(symbol)}
      >
        <Icon name="close" size={13} />
      </button>
    </li>
  );
}

const STATUS = {
  active: ['Watching', 'good'],
  triggered: ['Hit', 'warn'],
  expired: ['Ended', ''],
  none: ['No alert', ''],
} as const;

export function LineRow({ line, small }: { line: Drawing; small?: boolean }) {
  const quote = useQuote(line.symbol);
  const target = levelNow(line);
  const away = quote && Math.abs(target / quote.last - 1) * 100;
  const status = line.alert?.status ?? 'none';
  const [label, look] = STATUS[status];
  const armed = status === 'active';
  const box = isBox(line);
  const ended = hasEnded(line) && !armed;
  const saving = useStore((s) => s.saving.includes(line.id));
  const blind = useStore((s) => s.blind?.sides.includes(sideOf(line.symbol)) ?? false);
  return (
    <li className="row">
      <button className="row-open" onClick={() => openLine(line)}>
        <span className="line-swatch" style={{ background: swatchOf(line) }} />
        <span className="row-copy">
          <strong>
            {coinName(line.symbol)} {lineName(line).toLowerCase()} {isPriceAlert(line) && price(target)}
            {line.locked && <Icon name="lock" size={13} />}
          </strong>
          <small>
            {isPriceAlert(line) ? quote && `${price(quote.last)} now` : <span className="mono">{box ? boxText(line) : price(target)}</span>}
            {box ? '' : ended ? ' (line has ended)' : away !== undefined && ` (${away.toFixed(away < 1 ? 2 : 1)}% away)`}
          </small>
          {!small && armed && <small>{saving ? 'Saving the alert' : `Since ${when(line.alert!.armedAt)}`}</small>}
          {line.alert?.note && <small>{line.alert.note}</small>}
        </span>
        {!small && !box && <span className={`pill ${armed && blind ? 'bad' : armed && saving ? '' : look}`}>{armed && saving ? 'Saving' : armed && blind ? 'No prices' : label}</span>}
      </button>
      <span className="row-actions">
        {!box && (
          <button
            className="icon-button"
            aria-pressed={armed}
            disabled={ended}
            aria-label={armed ? 'Turn off alert' : 'Set alert'}
            title={ended ? 'This line has ended. Extend it right on the chart first' : armed ? 'Turn off alert' : 'Set alert'}
            onClick={() => (armed ? removeAlert(line.id) : setAlert(line.id, line.alert?.note ?? ''))}
          >
            <Icon name="bell" size={15} />
          </button>
        )}
        {!small && (
          <button className="icon-button danger" aria-label={isPriceAlert(line) ? 'Delete price alert' : 'Delete line'} title="Delete" onClick={() => deleteLine(line)}>
            <Icon name="trash" size={15} />
          </button>
        )}
      </span>
    </li>
  );
}

export function HitRow({ event }: { event: HitEvent }) {
  const late = lateBy(event);
  return (
    <li className="row">
      <button className="row-open" onClick={() => openHit(event)}>
        <span className="coin-mark">
          <Icon name="bell" size={15} />
        </span>
        <span className="row-copy">
          <strong>{hitTitle(event)}</strong>
          <small>
            {when(event.hitAt)}
            {event.note && `, ${event.note}`}
          </small>
          {late && <small className="late">Found {late} later, when the server could check again</small>}
        </span>
        <span className="row-price">
          <strong>{price(event.price)}</strong>
        </span>
      </button>
    </li>
  );
}

export function SignInFirst() {
  return (
    <div className="empty-state">
      <span className="empty-illustration">
        <Icon name="bell" size={17} />
      </span>
      <strong>Sign in to use alerts</strong>
      <span>Your lines are saved to your account, and you get an alert when price reaches them.</span>
      <button className="button" onClick={() => setState({ dialog: 'account' })}>
        Sign in
      </button>
    </div>
  );
}

export function Empty({ title, text, action, onAction }: { title: string; text: string; action?: string; onAction?: () => void }) {
  return (
    <div className="empty-state">
      <span className="empty-illustration">
        <Icon name="bell" size={17} />
      </span>
      <strong>{title}</strong>
      <span>{text}</span>
      {action && (
        <button className="button secondary" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  );
}

import { isPriceAlert } from '../format';
import { setState, useStore } from '../store';
import type { Drawing } from '../types';
import { clearHistory } from './confirm';
import { Icon, type IconName } from './icons';
import { blindText, SERVER_TEXT } from './Sidebar';
import { go } from './nav';
import { CoinRow, Empty, HitRow, LineRow, SignInFirst } from './rows';

function Metric({ label, value, hint, icon }: { label: string; value: number; hint: string; icon: IconName }) {
  return (
    <article className="metric-card">
      <div className="metric-head">
        <span>{label}</span>
        <span className="metric-icon">
          <Icon name={icon} size={14} />
        </span>
      </div>
      <div className="metric-value">
        <strong>{value}</strong>
        <small>{hint}</small>
      </div>
    </article>
  );
}

export function Home() {
  const blind = useStore((s) => s.blind);
  const signedIn = useStore((s) => s.signedIn);
  const server = useStore((s) => s.server);
  const telegram = useStore((s) => s.user?.telegram);
  const drawings = useStore((s) => s.drawings);
  const events = useStore((s) => s.events);
  const coins = useStore((s) => s.watchlist.length);
  const watching = drawings.filter((d) => d.alert?.status === 'active').length;
  const live = signedIn && server === 'live';

  const [title, text] = !signedIn
    ? ['Draw a line, get an alert', 'Sign in, draw a trend line or a horizontal line on the chart, and turn on its alert.']
    : live
      ? ['Your alerts are being watched', 'The server compares your alerts with live prices. Hits while it is off are not reported.']
      : server === 'blind'
        ? [blind ? blindText(blind).long : 'The server can’t read Binance prices', blind?.refused ? 'Binance does not give prices to servers in this location.' : 'It keeps trying. Your alerts work again when prices are back.']
        : ['The alert server is waking up', 'This takes about a minute. Then it watches your alerts again.'];

  return (
    <div className="page-stack">
      <section className="hero-card">
        <div className="hero-copy">
          <span className={`state-pill ${live ? 'live' : ''}`}>
            <i />
            {!signedIn ? 'Off' : server === 'blind' && blind ? blindText(blind).short : SERVER_TEXT[server].short}
          </span>
          <h2>{title}</h2>
          <p>{text}</p>
          <div className="hero-meta">
            <span>
              Market <strong>Binance Spot and Futures</strong>
            </span>
            <span>
              Watching <strong>{watching === 1 ? '1 alert' : `${watching} alerts`}</strong>
            </span>
            {telegram && (
              <span>
                Telegram <strong>{telegram.problem ? 'Problem' : telegram.connected ? 'On' : 'Off'}</strong>
              </span>
            )}
          </div>
        </div>
        <div className="hero-actions">
          <button className="button" onClick={() => (signedIn ? go('chart') : setState({ dialog: 'account' }))}>
            {signedIn ? 'Open chart' : 'Sign in'}
          </button>
          {telegram && (!telegram.connected || telegram.problem) && (
            <button className="button secondary" onClick={() => setState({ dialog: 'telegram' })}>
              {telegram.problem ? 'Fix Telegram' : 'Send to Telegram'}
            </button>
          )}
        </div>
      </section>
      <section className="metric-grid" aria-label="Totals">
        <Metric label="Coins" value={coins} hint="In your watchlist" icon="coins" />
        <Metric label="Chart lines" value={drawings.filter((d) => !isPriceAlert(d)).length} hint="Drawn" icon="lines" />
        <Metric label="Alerts" value={watching} hint="Watching now" icon="bell" />
        <Metric label="Hits" value={events.length} hint="Recent" icon="logs" />
      </section>
      <section className="content-card">
        <div className="section-heading">
          <h2>Recent hits</h2>
        </div>
        {events.length ? (
          <ul className="row-list">
            {events.slice(0, 8).map((e) => (
              <HitRow key={e.id} event={e} />
            ))}
          </ul>
        ) : (
          <Empty title="All quiet for now" text="When price hits one of your lines, it appears here." />
        )}
      </section>
    </div>
  );
}

export function Watchlist() {
  const watchlist = useStore((s) => s.watchlist);
  const add = () => setState({ dialog: 'symbols' });
  return (
    <section className="content-card">
      <div className="section-heading">
        <div>
          <h2>
            Coins <span className="count">{watchlist.length}</span>
          </h2>
          <p>Choose a coin to open its chart.</p>
        </div>
        <button className="button" onClick={add}>
          Add coin
        </button>
      </div>
      {watchlist.length ? (
        <ul className="row-list columns">
          {watchlist.map((s) => (
            <CoinRow key={s} symbol={s} />
          ))}
        </ul>
      ) : (
        <Empty title="No coins yet" text="Add the coins you follow to see their live prices." />
      )}
    </section>
  );
}

function LineList({ title, about, lines }: { title: string; about?: string; lines: Drawing[] }) {
  return (
    <section className="content-card">
      <div className="section-heading">
        <div>
          <h2>
            {title} <span className="count">{lines.length}</span>
          </h2>
          {about && <p>{about}</p>}
        </div>
      </div>
      <ul className="row-list">
        {lines.map((d) => (
          <LineRow key={d.id} line={d} />
        ))}
      </ul>
    </section>
  );
}

export function Lines() {
  const all = useStore((s) => s.drawings);
  const signedIn = useStore((s) => s.signedIn);
  const tab = useStore((s) => s.linesTab);
  if (!signedIn) return <SignInFirst />;
  const lines = all.filter((d) => !isPriceAlert(d)).reverse();
  const withAlert = lines.filter((d) => d.alert);
  const watching = withAlert.filter((d) => d.alert?.status === 'active');
  const finished = withAlert.filter((d) => d.alert?.status !== 'active');
  const tabs = [
    { id: 'all', label: 'All lines', count: lines.length },
    { id: 'alerts', label: 'Lines with alerts', count: withAlert.length },
  ] as const;
  const toChart = { action: 'Open chart', onAction: () => go('chart') };
  return (
    <div className="page-stack">
      <div className="segmented page-tabs" role="group" aria-label="Which lines to show">
        {tabs.map((t) => (
          <button key={t.id} aria-pressed={tab === t.id} onClick={() => setState({ linesTab: t.id })}>
            {t.label} <b>{t.count}</b>
          </button>
        ))}
      </div>
      {tab === 'all' ? (
        lines.length ? (
          <LineList title="All lines" about="Every line you drew, newest first. Press a bell to set an alert." lines={lines} />
        ) : (
          <section className="content-card">
            <Empty title="No lines yet" text="Lines you draw on the chart appear here." {...toChart} />
          </section>
        )
      ) : withAlert.length ? (
        <>
          {watching.length > 0 && <LineList title="Watching now" about="Each alert fires once." lines={watching} />}
          {finished.length > 0 && <LineList title="Finished" about="The alert fired, or the line ended. Press the bell to use the line again." lines={finished} />}
        </>
      ) : (
        <section className="content-card">
          <Empty title="No line has an alert" text="Select a line on the chart, then choose “Set alert”." {...toChart} />
        </section>
      )}
    </div>
  );
}

export function Logs() {
  const events = useStore((s) => s.events);
  const signedIn = useStore((s) => s.signedIn);
  if (!signedIn) return <SignInFirst />;
  return (
    <section className="content-card">
      <div className="section-heading">
        <div>
          <h2>
            Hits <span className="count">{events.length}</span>
          </h2>
          <p>Choose one to see the moment on the chart.</p>
        </div>
        {events.length > 0 && (
          <button className="button secondary clear" onClick={clearHistory}>
            <Icon name="trash" size={15} /> Clear history
          </button>
        )}
      </div>
      {events.length ? (
        <ul className="row-list">
          {events.map((e) => (
            <HitRow key={e.id} event={e} />
          ))}
        </ul>
      ) : (
        <Empty title="All quiet for now" text="When price hits one of your lines, it appears here." />
      )}
    </section>
  );
}

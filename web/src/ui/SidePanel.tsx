import { setState, useStore } from '../store';
import { togglePanel } from './nav';
import { CoinRow, HitRow, LineRow } from './rows';

/** Beside the chart on wide screens, so coins and alerts stay in view while drawing. */
export function SidePanel() {
  const panel = useStore((s) => s.panel);
  const watchlist = useStore((s) => s.watchlist);
  const events = useStore((s) => s.events);
  const drawings = useStore((s) => s.drawings);
  const unseen = events.filter((e) => !e.seen).length;
  const active = drawings.filter((d) => d.alert?.status === 'active');
  if (!panel) return null;
  return (
    <aside className="side-card">
      <div className="side-head">
        <div className="segmented">
          <button aria-pressed={panel === 'watchlist'} onClick={() => togglePanel('watchlist')}>
            Watchlist
          </button>
          <button aria-pressed={panel === 'alerts'} onClick={() => togglePanel('alerts')}>
            Alerts {unseen > 0 && <b>{unseen}</b>}
          </button>
        </div>
        {panel === 'watchlist' && (
          <button className="button secondary small" onClick={() => setState({ dialog: 'symbols' })}>
            Add coin
          </button>
        )}
      </div>
      <div className="side-body">
        {panel === 'watchlist' ? (
          <ul className="row-list compact">
            {watchlist.map((s) => (
              <CoinRow key={s} symbol={s} />
            ))}
          </ul>
        ) : (
          <>
            <h3>Watching</h3>
            {active.length ? (
              <ul className="row-list compact">
                {active.map((d) => (
                  <LineRow key={d.id} line={d} small />
                ))}
              </ul>
            ) : (
              <p className="soft">Draw a line, then choose “Set alert”.</p>
            )}
            {events.length > 0 && <h3>Hit</h3>}
            <ul className="row-list compact">
              {events.slice(0, 30).map((e) => (
                <HitRow key={e.id} event={e} />
              ))}
            </ul>
          </>
        )}
      </div>
    </aside>
  );
}

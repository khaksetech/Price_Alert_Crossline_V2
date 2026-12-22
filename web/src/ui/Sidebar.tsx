import { isPriceAlert } from '../format';
import { setState, useStore, type State, type View } from '../store';
import { BrandMark, Icon, type IconName } from './icons';
import { go } from './nav';

export const SERVER_TEXT: Record<State['server'], { short: string; long: string }> = {
  idle: { short: 'Not signed in', long: 'Alerts are off' },
  waking: { short: 'Waking up', long: 'Server is waking up' },
  checking: { short: 'Checking', long: 'Checking missed prices' },
  blind: { short: 'No prices', long: 'Can’t read Binance prices' },
  live: { short: 'Live', long: 'Alerts are live' },
};

/** What to say when the server can't read a market. */
export function blindText({ sides, refused }: NonNullable<State['blind']>): { short: string; long: string; small: string } {
  const only = sides.length === 1 ? sides[0] : null;
  const small = refused
    ? 'Binance refuses this server'
    : only
      ? `${only === 'futures' ? 'Spot' : 'Futures'} alerts still work`
      : 'Alerts will come late';
  if (only === 'futures') return { short: 'No Futures alerts', long: 'Futures alerts don’t work', small };
  if (only === 'spot') return { short: 'No Spot alerts', long: 'Spot alerts don’t work', small };
  return { short: 'No prices', long: 'Can’t read Binance prices', small };
}

function Item({ icon, label, active, badge, onClick }: { icon: IconName; label: string; active?: boolean; badge?: number; onClick: () => void }) {
  return (
    <button className="nav-item" aria-current={active ? 'page' : undefined} onClick={onClick}>
      <span className="nav-icon">
        <Icon name={icon} size={15} />
      </span>
      <span>{label}</span>
      {badge ? <span className="nav-badge">{badge}</span> : null}
    </button>
  );
}

export function Sidebar() {
  const view = useStore((s) => s.view);
  const menu = useStore((s) => s.menu);
  const server = useStore((s) => s.server);
  const blind = useStore((s) => s.blind);
  const trouble = server === 'blind' && blind ? blindText(blind) : null;
  const user = useStore((s) => s.user);
  const signedIn = useStore((s) => s.signedIn);
  const watching = useStore((s) => s.drawings.filter((d) => d.alert?.status === 'active').length);
  const prices = useStore((s) => s.drawings.filter((d) => d.alert?.status === 'active' && isPriceAlert(d)).length);
  const unseen = useStore((s) => s.events.filter((e) => !e.seen).length);
  const page = (name: View) => ({ active: view === name, onClick: () => go(name) });
  const dialog = (name: 'account' | 'telegram') => () => setState({ dialog: name, menu: false });

  return (
    <>
      {menu && <button className="sidebar-backdrop" aria-label="Close menu" onClick={() => setState({ menu: false })} />}
      <aside className={`sidebar${menu ? ' open' : ''}`}>
        <div className="brand">
          <BrandMark />
          <div>
            <strong>Crossline</strong>
            <small>Chart line alerts</small>
          </div>
        </div>
        <nav className="nav-list" aria-label="Main menu">
          <div className="nav-group">
            <span className="nav-group-label">Workspace</span>
            <Item icon="home" label="Overview" {...page('home')} />
            <Item icon="chart" label="Live Chart" {...page('chart')} />
            <Item icon="coins" label="Watchlist" {...page('watchlist')} />
          </div>
          <div className="nav-group">
            <span className="nav-group-label">Alerts</span>
            <Item icon="price" label="Price Alerts" badge={prices} {...page('price')} />
            <Item icon="lines" label="Chart Lines" badge={watching - prices} {...page('lines')} />
            <Item icon="logs" label="Alert Logs" badge={unseen} {...page('logs')} />
          </div>
          <div className="nav-group">
            <span className="nav-group-label">System</span>
            {user?.telegram.available && <Item icon="send" label="Telegram" onClick={dialog('telegram')} />}
            <Item icon="user" label={signedIn ? (user?.username ?? 'Account') : 'Sign in'} onClick={dialog('account')} />
          </div>
        </nav>
        <div className={`sidebar-status ${server}`} role="status">
          <span className="status-dot" />
          <div>
            <strong>{trouble?.long ?? SERVER_TEXT[server].long}</strong>
            <small>{trouble ? trouble.small : signedIn ? `${watching} ${watching === 1 ? 'alert' : 'alerts'} on` : 'Sign in to turn them on'}</small>
          </div>
          <span className="sidebar-status-wave" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>
      </aside>
    </>
  );
}

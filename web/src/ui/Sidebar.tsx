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
  const user = useStore((s) => s.user);
  const signedIn = useStore((s) => s.signedIn);
  const watching = useStore((s) => s.drawings.filter((d) => d.alert?.status === 'active').length);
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
            <Item icon="lines" label="Chart Lines" badge={watching} {...page('lines')} />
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
            <strong>{SERVER_TEXT[server].long}</strong>
            <small>{server === 'blind' ? 'Alerts will come late' : signedIn ? `${watching} ${watching === 1 ? 'line' : 'lines'} watched` : 'Sign in to turn them on'}</small>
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

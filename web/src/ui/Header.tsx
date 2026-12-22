import { setState, useStore, type View } from '../store';
import { Icon, type IconName } from './icons';
import { blindText, SERVER_TEXT } from './Sidebar';

const TITLES: Record<View, { icon: IconName; title: string; about: string }> = {
  home: { icon: 'home', title: 'Overview', about: 'Your alerts and the latest hits' },
  chart: { icon: 'chart', title: 'Live Chart', about: 'Live Binance candles and your alert lines' },
  watchlist: { icon: 'coins', title: 'Watchlist', about: 'The coins you follow, with live prices' },
  price: { icon: 'price', title: 'Price Alerts', about: 'Get an alert when price crosses above or below your price' },
  lines: { icon: 'lines', title: 'Chart Lines', about: 'Every trend line and horizontal line you drew' },
  logs: { icon: 'logs', title: 'Alert Logs', about: 'Every time price hit one of your lines' },
};

export function Header() {
  const view = useStore((s) => s.view);
  const theme = useStore((s) => s.theme);
  const server = useStore((s) => s.server);
  const unsaved = useStore((s) => s.unsaved);
  const blind = useStore((s) => s.blind);
  const signedIn = useStore((s) => s.signedIn);
  const { icon, title, about } = TITLES[view];
  return (
    <header className="page-header">
      <button className="icon-button mobile-menu" aria-label="Open menu" onClick={() => setState({ menu: true })}>
        <Icon name="menu" />
      </button>
      <div className="page-title-icon">
        <Icon name={icon} size={18} />
      </div>
      <div className="page-title-copy">
        <h1>{title}</h1>
        <p>{about}</p>
      </div>
      <div className="header-actions">
        {signedIn && server !== 'idle' && (
          <span className={`connection-state ${server}`} title={SERVER_TEXT[server].long}>
            <i />
            {server === 'waking' && unsaved > 0 ? 'Waking up, changes are kept' : server === 'blind' && blind ? blindText(blind).short : SERVER_TEXT[server].short}
          </span>
        )}
        <button
          className="icon-button"
          aria-label={theme === 'dark' ? 'Use light colors' : 'Use dark colors'}
          title={theme === 'dark' ? 'Light colors' : 'Dark colors'}
          onClick={() => setState({ theme: theme === 'dark' ? 'light' : 'dark' })}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        {!signedIn && (
          <button className="button" onClick={() => setState({ dialog: 'account' })}>
            Sign in
          </button>
        )}
      </div>
    </header>
  );
}

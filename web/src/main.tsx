import '@fontsource-variable/inter';
import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { startPrices } from './prices';
import { startServer } from './server';
import { getState, useStore } from './store';
import './styles.css';
import { ChartView } from './ui/ChartView';
import { Dialogs } from './ui/Dialogs';
import { Header } from './ui/Header';
import { Home, Lines, Logs, Watchlist } from './ui/pages';
import { PriceAlerts } from './ui/PriceAlerts';
import { Sidebar } from './ui/Sidebar';
import { Toasts } from './ui/Toasts';

const PAGES = { home: Home, chart: ChartView, watchlist: Watchlist, price: PriceAlerts, lines: Lines, logs: Logs };

document.documentElement.dataset.theme = getState().theme;

function App() {
  const theme = useStore((s) => s.theme);
  const view = useStore((s) => s.view);
  const Page = PAGES[view];
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return (
    <>
      <Sidebar />
      <div className="main-area">
        <Header />
        <main className={`page-content ${view}`}>
          <Page />
        </main>
      </div>
      <Dialogs />
      <Toasts />
    </>
  );
}

startPrices();
startServer();
createRoot(document.getElementById('root')!).render(<App />);

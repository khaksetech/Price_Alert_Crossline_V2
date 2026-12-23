import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { loadCoins, type Ticker } from '../binance';
import { coinName, pair, percent, price, sideOf, type Side } from '../format';
import { enter, inviteNeeded, leave, reload, telegramCheck, telegramLink, telegramStop } from '../server';
import { getState, setState, useStore, type Confirm } from '../store';
import { removeCoin } from './confirm';
import { BrandMark, Icon } from './icons';
import { pickCoin } from './nav';
import { SideTabs } from './SideTabs';

const close = () => setState({ dialog: null });

function Dialog({ title, brand, children }: { title: string; brand?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector('input')?.focus();
  }, []);
  return (
    <dialog ref={ref} onClose={close} onClick={(e) => e.target === ref.current && close()} aria-label={title}>
      <div className={`dialog-body${brand ? ' branded' : ''}`}>
        <button className="dialog-close" aria-label="Close" onClick={close}>
          <Icon name="close" />
        </button>
        {brand && <BrandMark size={58} />}
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

function Account() {
  const signedIn = useStore((s) => s.signedIn);
  const user = useStore((s) => s.user);
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [invite, setInvite] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!signedIn) inviteNeeded().then(setInvite, () => {});
  }, [signedIn]);

  if (signedIn) {
    return (
      <Dialog title={user?.username ?? 'Account'}>
        <p>Your lines and alerts are saved to this account. Sign in on another device to see them there.</p>
        <button
          className="button delete at-end"
          onClick={() => {
            leave();
            close();
          }}
        >
          Sign out
        </button>
      </Dialog>
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '');
    setBusy(true);
    setProblem('');
    const timer = setTimeout(() => setSlow(true), 3000);
    try {
      await enter(mode, { username: text('username'), password: text('password'), inviteCode: text('inviteCode') });
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      clearTimeout(timer);
      setBusy(false);
      setSlow(false);
    }
  };

  const action = mode === 'login' ? 'Sign in' : 'Create account';
  return (
    <Dialog title={mode === 'login' ? 'Welcome back' : 'Create your account'} brand>
      <p>Your lines and alerts are saved here, so they are safe when the server sleeps.</p>
      <form className="stack" onSubmit={submit}>
        <label>
          Username
          <input name="username" autoComplete="username" autoCapitalize="none" required minLength={3} maxLength={30} />
        </label>
        <label>
          Password
          <span className="password-field">
            <input name="password" type={visible ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={8} />
            <button type="button" aria-pressed={visible} aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
              {visible ? 'Hide' : 'Show'}
            </button>
          </span>
        </label>
        {mode === 'signup' && invite && (
          <label>
            Invite code
            <input name="inviteCode" required />
          </label>
        )}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <button className="button" disabled={busy}>
          {busy && <span className="spinner" />}
          {busy ? 'Please wait' : action}
        </button>
        {slow && <p className="soft">The alert server was asleep. It needs about a minute to wake up.</p>}
      </form>
      <button
        className="link"
        onClick={() => {
          setMode(mode === 'login' ? 'signup' : 'login');
          setProblem('');
        }}
      >
        {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
      </button>
    </Dialog>
  );
}

function Symbols() {
  const [coins, setCoins] = useState<Ticker[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState('');
  const watchlist = useStore((s) => s.watchlist);

  const [side, setSide] = useState<Side>(() => {
    const { view, priceCoin, symbol } = getState();
    return sideOf((view === 'price' && priceCoin) || symbol);
  });

  useEffect(() => {
    let current = true;
    setCoins(null);
    setFailed(false);
    loadCoins(side).then(
      (list) => current && setCoins(list),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [side]);

  const wanted = search.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
  const rank = (t: Ticker) => {
    const [base, quote] = pair(t.symbol);
    return (base === wanted ? 0 : base.startsWith(wanted) ? 1 : 2) * 10 + (quote.startsWith('USDT') ? 0 : quote.startsWith('USDC') ? 1 : 2);
  };
  const found = (coins ?? [])
    .filter((t) => t.symbol.includes(wanted) && (wanted || pair(t.symbol)[1].startsWith('USDT')))
    .sort((a, b) => rank(a) - rank(b) || b.volume - a.volume)
    .slice(0, 60);

  const toggle = (symbol: string) =>
    watchlist.includes(symbol) ? removeCoin(symbol) : setState({ watchlist: [...watchlist, symbol] });

  return (
    <Dialog title="Choose a coin">
      <SideTabs side={side} onChange={setSide} />
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (found[0]) pickCoin(found[0].symbol);
        }}
      >
        <Icon name="search" size={18} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="BTC, ETH, SOL" aria-label="Search coins" />
      </form>
      <ul className="row-list compact results">
        {found.map((t) => {
          const added = watchlist.includes(t.symbol);
          return (
            <li key={t.symbol} className="row">
              <button className="row-open" onClick={() => pickCoin(t.symbol)}>
                <span className="coin-mark">{pair(t.symbol)[0].slice(0, 1)}</span>
                <span className="row-copy">
                  <strong>{pair(t.symbol)[0]}</strong>
                  <small>{pair(t.symbol)[1]}</small>
                </span>
                <span className="row-price">
                  <strong>{price(t.last)}</strong>
                  <small className={t.change < 0 ? 'down' : 'up'}>{percent(t.change)}</small>
                </span>
              </button>
              <button
                className="icon-button star"
                onClick={() => toggle(t.symbol)}
                aria-pressed={added}
                aria-label={`${coinName(t.symbol)} in watchlist`}
                title={added ? 'Remove from watchlist' : 'Add to watchlist'}
              >
                <Icon name="star" size={18} />
              </button>
            </li>
          );
        })}
      </ul>
      {!coins && !failed && <p className="soft">Loading coins</p>}
      {failed && <p className="soft">The coin list did not load. Close this and try again.</p>}
      {coins && !found.length && <p className="soft">No coin matches “{search}”.</p>}
    </Dialog>
  );
}

function TelegramDialog() {
  const connected = useStore((s) => s.user?.telegram.connected);
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (connected) return;
    let open = true;
    telegramLink().then(
      (link) => open && setUrl(link),
      (error) => open && setProblem(error.message),
    );
    const timer = setInterval(async () => {
      if (await telegramCheck().catch(() => false)) {
        clearInterval(timer);
        await reload().catch(() => {});
      }
    }, 3000);
    return () => {
      open = false;
      clearInterval(timer);
    };
  }, [connected]);

  if (connected) {
    return (
      <Dialog title="Telegram is on">
        <p>You get a Telegram message each time price hits a line with an alert, even when this page is closed.</p>
        <button className="button delete at-end" onClick={() => telegramStop().catch(() => {})}>
          Stop Telegram messages
        </button>
      </Dialog>
    );
  }
  return (
    <Dialog title="Send alerts to Telegram">
      <p>Open the bot in Telegram and press Start. This window changes by itself when it is connected.</p>
      {problem ? (
        <p className="problem" role="alert">
          {problem}
        </p>
      ) : url ? (
        <a className="button" href={url} target="_blank" rel="noreferrer">
          Open Telegram
        </a>
      ) : (
        <p className="soft">Preparing your link</p>
      )}
    </Dialog>
  );
}

/** Yes or cancel. Cancel has the focus, so pressing Enter by accident deletes nothing. */
function ConfirmBox({ title, text, yes, run }: Confirm) {
  const box = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    box.current?.showModal();
    cancel.current?.focus();
  }, []);
  const shut = () => box.current?.close();
  return (
    <dialog
      ref={box}
      className="confirm"
      role="alertdialog"
      aria-label={title}
      aria-describedby="confirm-text"
      onClose={() => setState({ confirm: null })}
      onClick={(e) => e.target === box.current && shut()}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        <p id="confirm-text">{text}</p>
        <div className="confirm-actions">
          <button ref={cancel} className="button secondary" onClick={shut}>
            Cancel
          </button>
          <button
            className="button delete"
            onClick={() => {
              run();
              shut();
            }}
          >
            {yes}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function Dialogs() {
  const confirm = useStore((s) => s.confirm);
  return (
    <>
      <OpenDialog />
      {confirm && <ConfirmBox {...confirm} />}
    </>
  );
}

function OpenDialog() {
  const dialog = useStore((s) => s.dialog);
  if (dialog === 'account') return <Account />;
  if (dialog === 'symbols') return <Symbols />;
  if (dialog === 'telegram' && getState().signedIn) return <TelegramDialog />;
  return null;
}

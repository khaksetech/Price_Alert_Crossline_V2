import { useState, type FormEvent } from 'react';
import { clock, untilNextClose } from '../bars';
import { coinName, isPriceAlert, pair, price as show } from '../format';
import { useQuote } from '../prices';
import { saveDrawing, serverTime, setAlert } from '../server';
import { ALERT_COLORS, setState, useStore } from '../store';
import { INTERVALS, type IntervalName } from '../types';
import { Icon } from './icons';
import { Empty, LineRow, SignInFirst } from './rows';

type Way = 'above' | 'below';

function NewAlert({ onSet }: { onSet: () => void }) {
  const chartCoin = useStore((s) => s.symbol);
  const symbol = useStore((s) => s.priceCoin) ?? chartCoin;
  const quote = useQuote(symbol);
  const [typed, setTyped] = useState('');
  const [chosen, setChosen] = useState<Way | null>(null);
  const [timeframe, setTimeframe] = useState<IntervalName | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');

  const target = Number(typed.replace(/[,\s]/g, ''));
  const valid = Number.isFinite(target) && target > 0 && target < 1e12;
  const now = quote?.last;
  // Until the person chooses, suggest the side that makes sense for the typed price.
  const way: Way = chosen ?? (valid && now && target < now ? 'below' : 'above');
  const passed = valid && now !== undefined && (way === 'above' ? now >= target : now <= target);
  const [base, quoteCoin] = pair(symbol);

  const hint = () => {
    const name = coinName(symbol);
    if (now === undefined) return `Loading the price of ${name}`;
    const closes = timeframe && `The ${timeframe} candle closes in ${clock(untilNextClose(timeframe, serverTime()))}.`;
    if (!valid) return `${name} is ${show(now)} now. ${closes ?? ''}`;
    if (timeframe) {
      return passed
        ? `${name} is ${show(now)}, already ${way} ${show(target)}. You get the alert if the ${timeframe} candle closes there. ${closes}`
        : `${name} is ${show(now)} now. You get the alert when a ${timeframe} candle closes ${way} ${show(target)}. ${closes}`;
    }
    return passed
      ? `${name} is ${show(now)}, already ${way} ${show(target)}. It must go back first, then cross ${way} again.`
      : `${name} is ${show(now)} now. It must move ${Math.abs((target / now - 1) * 100).toFixed(2)}% to cross ${way} ${show(target)}.`;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return setProblem('Type a price, like 450.5');
    const id = crypto.randomUUID();
    saveDrawing({
      id,
      symbol,
      kind: way,
      t1: 0,
      p1: target,
      t2: 0,
      p2: target,
      extend: true,
      timeframe,
      color: ALERT_COLORS[way],
      alert: null,
    });
    setAlert(id, note.trim());
    onSet();
    setTyped('');
    setNote('');
    setChosen(null);
    setProblem('');
  };

  return (
    <form className="content-card price-form" onSubmit={submit}>
      <div className="section-heading">
        <div>
          <h2>New price alert</h2>
          <p>It works on Spot and Futures, and it fires once.</p>
        </div>
      </div>
      <div className="price-fields">
        <div className="field">
          <span>Coin</span>
          <button type="button" className="pair-button" onClick={() => setState({ dialog: 'symbols' })} aria-label={`${coinName(symbol)}. Change coin`}>
            <span className="coin-mark">{base.slice(0, 1)}</span>
            <strong>{base}</strong>
            <span>{quoteCoin}</span>
            <Icon name="search" size={15} />
          </button>
        </div>
        <div className="field">
          <span>When price</span>
          <div className="segmented ways" role="group" aria-label="Direction">
            {(['above', 'below'] as const).map((name) => (
              <button key={name} type="button" className={name} aria-pressed={way === name} onClick={() => setChosen(name)}>
                {timeframe ? 'Closes' : 'Crosses'} {name}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          Candle close
          <select value={timeframe ?? ''} onChange={(e) => setTimeframe((e.target.value || null) as IntervalName | null)}>
            <option value="">Don’t wait</option>
            {INTERVALS.map((name) => (
              <option key={name} value={name}>
                {name} close
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Price
          <input
            value={typed}
            inputMode="decimal"
            autoComplete="off"
            placeholder={now ? show(now) : '0.00'}
            aria-invalid={problem !== ''}
            onChange={(e) => {
              setTyped(e.target.value);
              setProblem('');
            }}
          />
        </label>
        <label className="field">
          Note (optional)
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Take profit" />
        </label>
      </div>
      <div className="price-foot">
        <p className={problem ? 'problem' : 'soft'} role={problem ? 'alert' : undefined}>
          {problem || hint()}
        </p>
        <button className="button" type="submit">
          <Icon name="bell" size={15} /> Set alert
        </button>
      </div>
    </form>
  );
}

export function PriceAlerts() {
  const signedIn = useStore((s) => s.signedIn);
  const drawings = useStore((s) => s.drawings);
  const [tab, setTab] = useState<'watching' | 'finished'>('watching');
  if (!signedIn) return <SignInFirst />;
  const mine = drawings.filter(isPriceAlert).reverse();
  const watching = mine.filter((d) => d.alert?.status === 'active');
  const finished = mine.filter((d) => d.alert?.status !== 'active');
  const tabs = [
    { id: 'watching', label: 'Watching now', lines: watching },
    { id: 'finished', label: 'Finished', lines: finished },
  ] as const;
  const lines = tab === 'watching' ? watching : finished;
  return (
    <div className="page-stack">
      <NewAlert onSet={() => setTab('watching')} />
      <section className="content-card">
        <div className="section-heading">
          <h2>Your price alerts</h2>
        </div>
        <div className="segmented page-tabs" role="group" aria-label="Which price alerts to show">
          {tabs.map((t) => (
            <button key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label} <b>{t.lines.length}</b>
            </button>
          ))}
        </div>
        {tab === 'finished' && lines.length > 0 && <p className="tab-note">These fired or are turned off. Press the bell to use one again.</p>}
        {lines.length > 0 ? (
          <ul className="row-list">
            {lines.map((d) => (
              <LineRow key={d.id} line={d} />
            ))}
          </ul>
        ) : tab === 'watching' ? (
          <Empty title="No price alert is on" text="Type a price above and choose “Set alert”." />
        ) : (
          <Empty title="Nothing finished yet" text="Alerts move here after they fire or when you turn them off." />
        )}
      </section>
    </div>
  );
}

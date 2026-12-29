import { useState } from 'react';
import type { Profile } from '../chart/profile';
import { boxText, duration, isPriceAlert, lineName, money, price, sideOf, swatchOf, when } from '../format';
import { hasEnded, isBox, levelNow } from '../line';
import { removeAlert, saveDrawing, setAlert } from '../server';
import { COLORS, getState, setState, useStore } from '../store';
import type { Drawing } from '../types';
import { deleteLine } from './confirm';
import { Icon } from './icons';

function describe(line: Drawing, digits: number, saving: boolean, profile?: Profile): string {
  if (line.kind === 'profile') {
    if (!profile) return 'Loading the volume from Binance';
    return `Most traded at ${price(profile.poc, digits)}. In total ${money(profile.total, line.symbol)}, ${Math.round(profile.buying * 100)}% buying`;
  }
  if (line.kind === 'range') return `${boxText(line, digits)}${line.t1 === line.t2 ? '' : ` in ${duration(Math.abs(line.t2 - line.t1))}`}`;
  if (line.kind === 'rect') return boxText(line, digits);
  const alert = line.alert;
  const level = price(levelNow(line), digits);
  const now = isPriceAlert(line) ? `${lineName(line)} ${level}` : line.kind === 'trend' ? `At ${level} now` : `At ${level}`;
  if (alert?.status === 'triggered' && alert.hitAt) return `Hit ${when(alert.hitAt)}`;
  if (hasEnded(line)) return `Ended ${when(line.t2)}. Extend it right to use an alert`;
  if (alert?.status !== 'active') return `${now}, no alert`;
  if (saving) return `${now}, saving the alert`;
  const { blind } = getState();
  if (blind?.sides.includes(sideOf(line.symbol))) {
    return blind.refused ? 'Alert can’t work: Binance refuses the alert server' : `${now}, waiting for prices`;
  }
  const since = `${now}, watching since ${when(alert.armedAt)}`;
  return line.kind === 'trend' && !line.extend ? `${since} until ${when(line.t2)}` : since;
}

/** Replaces the help text under the chart when a line is selected. */
export function LineBar({ line, digits, profile }: { line: Drawing; digits: number; profile?: Profile }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(line.alert?.note ?? '');
  const armed = line.alert?.status === 'active';
  useStore((s) => s.blind); // describe() mentions it
  const saving = useStore((s) => s.saving.includes(line.id));

  if (editing && !armed) {
    return (
      <form
        className="inspector"
        onSubmit={(e) => {
          e.preventDefault();
          setAlert(line.id, note.trim());
          setEditing(false);
        }}
      >
        <input value={note} maxLength={200} autoFocus onChange={(e) => setNote(e.target.value)} placeholder="Note (optional), like: take profit" aria-label="Note (optional)" />
        <button className="button" type="submit">
          Set alert
        </button>
        <button className="button secondary" type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </form>
    );
  }

  return (
    <section className={`inspector${isBox(line) ? ' shape' : ''}${line.kind === 'profile' ? ' long' : ''}`} aria-label="Selected line">
      <span className="line-swatch" style={{ background: swatchOf(line) }} />
      <div className="inspector-copy">
        <strong>
          {isPriceAlert(line) ? 'Price alert' : lineName(line)}
          {line.locked && ' (locked)'}
        </strong>
        <small>{describe(line, digits, saving, profile)}</small>
      </div>
      <span className="swatches" hidden={isPriceAlert(line) || line.kind === 'range' || line.kind === 'profile'}>
        {COLORS.map((color) => (
          <button
            key={color}
            aria-label={`Line color ${color}`}
            aria-pressed={line.color === color}
            onClick={() => {
              // Phones have room for one dot only, so there a tap goes to the next color.
              const single = matchMedia('(max-width: 480px)').matches;
              const next = single ? COLORS[(COLORS.indexOf(color) + 1) % COLORS.length] : color;
              saveDrawing({ ...line, color: next });
              setState({ color: next });
            }}
          >
            <i style={{ background: color }} />
          </button>
        ))}
      </span>
      {line.kind === 'trend' && !hasEnded(line) && !line.locked && (
        <button className="icon-button" title="Extend right" aria-label="Extend right" aria-pressed={line.extend} onClick={() => saveDrawing({ ...line, extend: !line.extend })}>
          <Icon name="extend" />
        </button>
      )}
      <button
        className="icon-button"
        title={line.locked ? 'Unlock' : 'Lock in place'}
        aria-label="Lock this line"
        aria-pressed={line.locked ?? false}
        onClick={() => saveDrawing({ ...line, locked: !line.locked })}
      >
        <Icon name={line.locked ? 'lock' : 'unlock'} />
      </button>
      <button className="icon-button danger" title="Delete" aria-label="Delete line" onClick={() => deleteLine(line)}>
        <Icon name="trash" />
      </button>
      {isBox(line) ? null : armed ? (
        <button className="button secondary" onClick={() => removeAlert(line.id)}>
          Turn off alert
        </button>
      ) : hasEnded(line) ? (
        <button className="button" onClick={() => saveDrawing({ ...line, extend: true })}>
          <Icon name="extend" size={15} /> Extend right
        </button>
      ) : (
        <button className="button" onClick={() => setEditing(true)}>
          <Icon name="bell" size={15} /> {line.alert ? 'Set alert again' : 'Set alert'}
        </button>
      )}
    </section>
  );
}

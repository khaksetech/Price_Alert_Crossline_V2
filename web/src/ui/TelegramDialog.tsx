import { useEffect, useState, type FormEvent } from 'react';
import { reload, telegramCheck, telegramLink, telegramPeople, telegramSave, telegramTest } from '../server';
import { useStore } from '../store';
import { stopTelegram } from './confirm';
import { Dialog } from './Dialogs';

const Problem = ({ text }: { text: string }) => (
  <p className="problem" role="alert">
    {text}
  </p>
);

/** Connect with the bot of this server: press Start, nothing to type. */
function ServerBot() {
  const [url, setUrl] = useState('');
  const [problem, setProblem] = useState('');
  useEffect(() => {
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
  }, []);
  return (
    <section className="telegram-way">
      <h3>Use our bot</h3>
      <p>Open the bot and press Start. This window changes by itself when it is connected.</p>
      {problem ? (
        <Problem text={problem} />
      ) : url ? (
        <a className="button" href={url} target="_blank" rel="noreferrer">
          Open Telegram
        </a>
      ) : (
        <p className="soft">Preparing your link</p>
      )}
    </section>
  );
}

/** Any bot, and any person or group that this bot may write to. */
function OwnBot({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const telegram = useStore((s) => s.user!.telegram);
  const [token, setToken] = useState('');
  const [chat, setChat] = useState(telegram.bot ? (telegram.chat ?? '') : '');
  const [found, setFound] = useState<{ bot: string; people: { id: string; name: string }[] } | null>(null);
  const [busy, setBusy] = useState<'save' | 'find' | null>(null);
  const [problem, setProblem] = useState('');
  const hasToken = token.trim() !== '' || telegram.bot !== null;

  const run = async (what: 'save' | 'find', work: () => Promise<void>) => {
    setBusy(what);
    setProblem('');
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!hasToken) return setProblem('Type the bot token first');
    if (!chat.trim()) return setProblem('Type the ID of the person who gets the alerts');
    void run('save', async () => {
      await telegramSave(token.trim(), chat.trim());
      onDone();
    });
  };

  return (
    <form className="telegram-way" onSubmit={save}>
      <h3>{telegram.bot ? 'Change bot or person' : 'Use your own bot'}</h3>
      <label>
        Bot token
        <input
          className="secret"
          value={token}
          onChange={(e) => {
            setToken(e.target.value);
            setFound(null);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={telegram.bot ? `Leave empty to keep @${telegram.bot}` : 'From @BotFather'}
        />
      </label>
      <div className="field">
        <label htmlFor="telegram-id">Send alerts to (user ID)</label>
        <div className="id-row">
          <input
            id="telegram-id"
            className="mono"
            value={chat}
            onChange={(e) => setChat(e.target.value)}
            autoComplete="off"
            placeholder="123456789"
          />
          <button
            type="button"
            className="button secondary"
            disabled={!hasToken || busy !== null}
            onClick={() => void run('find', async () => setFound(await telegramPeople(token.trim())))}
          >
            {busy === 'find' ? 'Looking' : 'Find ID'}
          </button>
        </div>
      </div>
      {found && (
        <div className="people" aria-live="polite">
          {found.people.length ? (
            found.people.map((p) => (
              <button type="button" key={p.id} aria-pressed={chat.trim() === p.id} onClick={() => setChat(p.id)}>
                <strong>{p.name}</strong>
                <span className="mono">{p.id}</span>
              </button>
            ))
          ) : (
            <p className="soft">
              Nobody wrote to @{found.bot} today. Open{' '}
              <a className="link" href={`https://t.me/${found.bot}`} target="_blank" rel="noreferrer">
                the bot
              </a>
              , press Start or send “hi”, then press Find ID again.
            </p>
          )}
        </div>
      )}
      <p className="soft">The person must open the bot and press Start first. For a group, add the bot to it.</p>
      {problem && <Problem text={problem} />}
      <div className="telegram-actions">
        {onCancel && (
          <button type="button" className="button secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="button" disabled={busy !== null}>
          {busy === 'save' ? 'Sending a test' : 'Save and send a test'}
        </button>
      </div>
    </form>
  );
}

export function TelegramDialog() {
  const telegram = useStore((s) => s.user?.telegram);
  const [editing, setEditing] = useState(false);
  const [test, setTest] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [problem, setProblem] = useState('');
  if (!telegram) return null;

  if (!telegram.connected) {
    return (
      <Dialog title="Send alerts to Telegram">
        {telegram.available && <ServerBot />}
        <OwnBot onDone={() => setEditing(false)} />
      </Dialog>
    );
  }
  if (editing) {
    return (
      <Dialog title="Telegram">
        <OwnBot onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </Dialog>
    );
  }
  const sendTest = async () => {
    setTest('busy');
    setProblem('');
    try {
      await telegramTest();
      setTest('sent');
    } catch (error) {
      setTest('idle');
      setProblem((error as Error).message);
    }
  };
  const trouble = problem || telegram.problem;
  return (
    <Dialog title={telegram.problem ? 'Telegram has a problem' : 'Telegram is on'}>
      <p>You get a Telegram message each time an alert is hit, even when this page is closed.</p>
      <dl className="telegram-facts">
        <dt>Bot</dt>
        <dd>{telegram.bot ? `@${telegram.bot}` : 'Our bot'}</dd>
        <dt>Sends to</dt>
        <dd>
          {telegram.name ?? 'You'} {telegram.chat && <span className="mono">{telegram.chat}</span>}
        </dd>
      </dl>
      {trouble && <Problem text={trouble} />}
      <div className="telegram-actions">
        <button className="button secondary" disabled={test === 'busy'} onClick={() => void sendTest()}>
          {test === 'busy' ? 'Sending' : test === 'sent' ? 'Test sent' : 'Send a test'}
        </button>
        <button className="button secondary" onClick={() => setEditing(true)}>
          {telegram.bot ? 'Change' : 'Use my own bot'}
        </button>
        <button className="button delete" onClick={() => stopTelegram(telegram.bot !== null)}>
          Stop
        </button>
      </div>
    </Dialog>
  );
}

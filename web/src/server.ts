/**
 * Everything that talks to the alert server on Render.
 *
 * The server may be asleep, so nothing here assumes a quick answer. Changes are
 * shown at once, kept in a queue in this browser, and sent in order as soon as
 * the server answers. Closing the tab does not lose them.
 */
import { API_URL } from './config';
import { duration, hitText, coinName, price , type Side } from './format';
import { load, save } from './saved';
import { FIRST_COINS, getState, setState, toast, type TelegramState } from './store';
import type { Drawing, HitEvent } from './types';

export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Change {
  method: 'PUT' | 'POST' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
}

let token = load<string | null>('token', null);
let queue = load<Change[]>('queue', []);
/** Server clock minus this device's clock. Phones and laptops are often a little off. */
let skew = load('skew', 0);
/** Has the list of this browser been joined with the one in the account? */
let listJoined = load('listJoined', false);
let sending = false;
let knownRevision = '';
let changes = 0;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const POLL = 5000;
export const serverTime = () => Date.now() + skew;

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const slow = setTimeout(() => {
    if (getState().server !== 'checking') setState({ server: 'waking' });
  }, 2500);
  try {
    const res = await fetch(API_URL + path, {
      method,
      headers: {
        accept: 'application/json',
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(100_000),
    });
    const isJson = res.headers.get('content-type')?.includes('json');
    if (!isJson || res.status >= 502) throw new Error('The server is still starting');
    const data = await res.json();
    if (!res.ok) throw new ServerError(res.status, data.error ?? 'Something went wrong');
    return data as T;
  } finally {
    clearTimeout(slow);
  }
}

/** Keeps trying while the server wakes up. Gives up at once on a real "no". */
async function patient<T>(method: string, path: string, body?: object): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call<T>(method, path, body);
    } catch (error) {
      if (error instanceof ServerError && error.status < 500) throw error;
      if (attempt >= 20) throw error;
      setState({ server: 'waking' });
      await wait(Math.min(8000, 1500 * (attempt + 1)));
    }
  }
}

// ----------------------------------------------------------------- account

export const inviteNeeded = () =>
  patient<{ inviteNeeded: boolean }>('GET', '/api/options').then((o) => o.inviteNeeded);

export async function enter(
  mode: 'login' | 'signup',
  form: { username: string; password: string; inviteCode: string },
): Promise<void> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = await patient<{ token: string }>('POST', `/api/${mode}`, { ...form, timeZone });
  token = result.token;
  save('token', token);
  save('lastHit', null);
  setState({ signedIn: true, dialog: null });
  await refresh();
  poll();
}

export function leave(): void {
  token = null;
  queue = [];
  knownRevision = '';
  clearTimeout(pollTimer);
  save('token', null);
  save('queue', []);
  save('listJoined', (listJoined = false));
  setState({ watchlist: FIRST_COINS, signedIn: false, user: null, drawings: [], events: [], selected: null, server: 'idle', unsaved: 0, saving: [] });
}

function sessionOver(): void {
  leave();
  toast({ tone: 'info', title: 'Sign in again to see your lines' });
}

// ---------------------------------------------------------------- receiving

interface Everything {
  rev: string;
  ready: boolean;
  now: number;
  username: string;
  /** null: nothing saved in the account yet. Missing: the server is older than this app. */
  watchlist?: string[] | null;
  telegram: TelegramState;
  drawings: Drawing[];
  events: HitEvent[];
}

async function refresh(): Promise<void> {
  const before = changes;
  const data = await call<Everything>('GET', '/api/everything');
  if (!token || changes !== before || queue.length) return; // newer local changes win, reload after they are saved
  knownRevision = data.rev;
  setState({
    drawings: data.drawings,
    events: data.events,
    user: { username: data.username, telegram: data.telegram },
  });
  announce(data.events);
  if (data.watchlist !== undefined) receiveCoins(data.watchlist);
}

export function poll(): void {
  clearTimeout(pollTimer);
  if (!token) return;
  void (async () => {
    try {
      const sent = Date.now();
      const status = await call<{ rev: string; ready: boolean; prices?: 'ok' | 'gap' | 'blind'; blind?: Side[]; refused?: boolean; now: number }>('GET', '/api/poll');
      const trip = Date.now() - sent;
      if (trip < 3000) save('skew', (skew = Math.round(status.now + trip / 2 - Date.now())));
      setState({
        server: status.prices === 'blind' ? 'blind' : status.ready && status.prices !== 'gap' ? 'live' : 'checking',
        blind: status.prices === 'blind' ? { sides: status.blind ?? ['spot'], refused: status.refused === true } : null,
      });
      if (status.rev !== knownRevision && !queue.length) await refresh();
      void flush();
    } catch (error) {
      if (error instanceof ServerError && error.status === 401) return sessionOver();
      setState({ server: 'waking' });
    }
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, POLL);
  })();
}

// ------------------------------------------------------------------ sending

function showQueue(): void {
  const saving = queue.map((c) => c.path.match(/^\/api\/drawings\/([^/]+)/)?.[1]).filter((id) => id !== undefined);
  setState({ unsaved: queue.length, saving });
}

function send(change: Change): void {
  queue.push(change);
  changes++;
  save('queue', queue);
  showQueue();
  void flush();
}

async function flush(): Promise<void> {
  if (sending || !queue.length || !token) return;
  sending = true;
  try {
    while (queue.length && token) {
      const { method, path, body } = queue[0];
      try {
        await patient(method, path, body);
      } catch (error) {
        if (!(error instanceof ServerError)) break; // still offline: the next poll tries again
        if (error.status === 401) return sessionOver();
        toast({ tone: 'error', title: 'That change was not saved', detail: error.message });
        knownRevision = '';
      }
      queue.shift();
      save('queue', queue);
      showQueue();
    }
  } finally {
    sending = false;
  }
  if (!queue.length && token) await refresh().catch(() => {});
}

// --------------------------------------------------------------- watchlist

function receiveCoins(saved: string[] | null): void {
  if (listJoined && saved) return setState({ watchlist: saved });
  // First time on this browser: keep the coins that were added here before.
  const here = getState().watchlist;
  const add = saved ? here.filter((s) => !saved.includes(s) && !FIRST_COINS.includes(s)) : here;
  save('listJoined', (listJoined = true));
  setState({ watchlist: [...(saved ?? []), ...add] });
  if (add.length || !saved) send({ method: 'POST', path: '/api/watchlist', body: { add } });
}

/** Add or remove one coin, on every device of this account. */
export function setCoin(symbol: string, on: boolean): void {
  const rest = getState().watchlist.filter((s) => s !== symbol);
  setState({ watchlist: on ? [...rest, symbol] : rest });
  if (getState().signedIn && listJoined) {
    send({ method: 'POST', path: '/api/watchlist', body: on ? { add: [symbol] } : { remove: [symbol] } });
  }
}

// ------------------------------------------------------- lines and alerts

const patch = (id: string, change: Partial<Drawing>) =>
  setState({ drawings: getState().drawings.map((d) => (d.id === id ? { ...d, ...change } : d)) });

export function saveDrawing(drawing: Drawing): void {
  const { drawings } = getState();
  const known = drawings.some((d) => d.id === drawing.id);
  setState({ drawings: known ? drawings.map((d) => (d.id === drawing.id ? drawing : d)) : [...drawings, drawing] });
  const { id, alert, ...line } = drawing;
  send({
    method: 'PUT',
    path: `/api/drawings/${id}`,
    body: { ...line, t1: Math.round(line.t1), t2: Math.round(line.t2), at: Math.round(serverTime()) },
  });
}

export function removeDrawing(id: string): void {
  const { drawings, selected } = getState();
  setState({ drawings: drawings.filter((d) => d.id !== id), selected: selected === id ? null : selected });
  send({ method: 'DELETE', path: `/api/drawings/${id}` });
}

export function setAlert(id: string, note: string): void {
  const at = Math.round(serverTime());
  patch(id, { alert: { status: 'active', note, armedAt: at, hitAt: null } });
  send({ method: 'POST', path: `/api/drawings/${id}/alert`, body: { note, at } });
  prepareSound();
  if ('Notification' in window && Notification.permission === 'default') {
    void Notification.requestPermission().catch(() => {});
  }
}

export function removeAlert(id: string): void {
  patch(id, { alert: null });
  send({ method: 'DELETE', path: `/api/drawings/${id}/alert` });
}

export function markSeen(): void {
  const { events } = getState();
  const newest = events.find((e) => !e.seen);
  if (!newest) return;
  setState({ events: events.map((e) => ({ ...e, seen: true })) });
  send({ method: 'POST', path: '/api/events/seen', body: { upTo: events[0].id } });
}

export function clearEvents(): void {
  const newest = getState().events[0];
  if (!newest) return;
  setState({ events: [], toasts: getState().toasts.filter((t) => !t.event) });
  send({ method: 'POST', path: '/api/events/clear', body: { upTo: newest.id } });
}

// ----------------------------------------------------------------- telegram

export const telegramLink = () => patient<{ url: string }>('POST', '/api/telegram/link').then((r) => r.url);
export const telegramCheck = () =>
  call<{ connected: boolean }>('POST', '/api/telegram/check').then((r) => r.connected);
export async function telegramStop(): Promise<void> {
  await patient('DELETE', '/api/telegram');
  await refresh();
}
export async function telegramSave(token: string, chat: string): Promise<void> {
  await patient('PUT', '/api/telegram', { ...(token && { token }), chat });
  await refresh();
}
export const telegramPeople = (token: string) =>
  patient<{ bot: string; people: { id: string; name: string }[] }>('POST', '/api/telegram/people', token ? { token } : {});
export async function telegramTest(): Promise<void> {
  await patient('POST', '/api/telegram/test', {});
  await refresh();
}
export const reload = () => refresh();

// -------------------------------------------------------- telling the person

export const hitTitle = (e: HitEvent) => `${coinName(e.symbol)} ${hitText(e)}`;
export const lateBy = (e: HitEvent): string | null =>
  e.foundAt - e.hitAt > 60_000 ? duration(e.foundAt - e.hitAt) : null;

function announce(events: HitEvent[]): void {
  const last = load<number | null>('lastHit', null);
  const newest = events[0]?.id ?? 0;
  save('lastHit', Math.max(newest, last ?? 0));
  const fresh = events.filter((e) => !e.seen && e.id > (last ?? 0)).reverse();
  if (!fresh.length) return;
  playSound();
  if (fresh.length > 3) {
    toast({ tone: 'alert', title: `${fresh.length} lines were hit`, detail: 'Open Alerts to see each one.' });
  } else {
    for (const event of fresh) {
      const late = lateBy(event);
      toast({
        tone: 'alert',
        title: hitTitle(event),
        detail: `At ${price(event.price)}${late ? `, ${late} before the server woke up` : ''}`,
        event,
      });
    }
  }
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    for (const event of fresh.slice(-3)) {
      try {
        new Notification(hitTitle(event), { body: `At ${price(event.price)}`, icon: '/icon.svg' });
      } catch {
        // Android Chrome allows this only from a service worker. Telegram covers phones.
      }
    }
  }
}

let audio: AudioContext | null = null;
export function prepareSound(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    audio = null;
  }
}

function playSound(): void {
  if (audio?.state !== 'running') return;
  [660, 880].forEach((pitch, i) => {
    const start = audio!.currentTime + i * 0.16;
    const tone = audio!.createOscillator();
    const level = audio!.createGain();
    tone.frequency.value = pitch;
    level.gain.setValueAtTime(0.0001, start);
    level.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
    level.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
    tone.connect(level).connect(audio!.destination);
    tone.start(start);
    tone.stop(start + 0.4);
  });
}

export function startServer(): void {
  showQueue();
  if (token) {
    poll();
    void flush();
  } else {
    // Start waking the server now, so signing in is quick. The answer is not needed.
    fetch(`${API_URL}/health`).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });
  window.addEventListener('pointerdown', prepareSound, { once: true });
}

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { checkSources } from '../src/check.js';

test('the price check tells apart: works, refused, and no answer', async () => {
  const http = createServer((req, res) => res.writeHead(req.url === '/ok' ? 200 : 451).end('{}'));
  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ok') return void socket.end('HTTP/1.1 451 No\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) =>
      ws.on('message', () => {
        ws.send('{"event":"subscribe"}');
        ws.send('{"data":[]}');
      }),
    );
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const at = `127.0.0.1:${(http.address() as AddressInfo).port}`;
  const text = await checkSources([
    { name: 'Good', history: `http://${at}/ok`, live: { url: `ws://${at}/ok`, hello: { op: 'x' } } },
    { name: 'Blocked', history: `http://${at}/no`, live: { url: `ws://${at}/no` } },
    { name: 'Gone', history: 'http://127.0.0.1:1/', live: { url: 'ws://127.0.0.1:1/' } },
  ]);
  assert.match(text, /Good\n  Price history: works\n  Live prices:   works/);
  assert.match(text, /Blocked\n  Price history: refused at this location \(451\)\n  Live prices:   refused \(451\)/);
  assert.match(text, /Gone\n  Price history: no answer\n  Live prices:   no answer/);
  wss.close();
  http.closeAllConnections();
  http.close();
});

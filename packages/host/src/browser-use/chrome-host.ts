import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  CHROME_EXTENSION_ORIGIN,
  chromeConnectionPath,
  chromeHarnessDirectory,
  chromeRelayDirectory,
  chromeRelayRequest,
  readChromeConnection,
  validateChromeRelayDirectory,
} from './chrome-connection.js';
import { withBrowserLock } from './coordinator.js';

type ProtocolMessage = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: unknown;
  error?: unknown;
};

/** Chrome owns stdin/stdout. Keep logs off the native messaging stream. */
export async function runChromeHost(origin: string | undefined): Promise<number> {
  if (origin !== CHROME_EXTENSION_ORIGIN) throw new Error('Unexpected Ateam extension origin.');
  const token = randomBytes(32).toString('hex');
  const connectionFile = chromeConnectionPath();
  const server = createServer();
  const cdp = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const pending = new Map<number, (reply: ProtocolMessage) => void>();
  let sequence = 0;
  let browser: WebSocket | undefined;
  let stopping = false;

  const send = (message: object) => {
    const payload = Buffer.from(JSON.stringify(message));
    if (payload.length > 1024 * 1024) {
      throw new Error('Chrome request exceeds the native messaging size limit.');
    }
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    process.stdout.write(Buffer.concat([header, payload]));
  };

  const request = (message: ProtocolMessage, reply: (data: ProtocolMessage) => void) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reply({
        id: message.id,
        error: { code: -32000, message: 'Ateam Chrome extension timed out.' },
      });
    }, 45_000);
    pending.set(id, (response) => {
      clearTimeout(timeout);
      reply({ ...response, id: message.id });
    });
    try {
      send({ ...message, id });
    } catch (error) {
      clearTimeout(timeout);
      pending.delete(id);
      reply({ id: message.id, error: { code: -32000, message: (error as Error).message } });
    }
  };

  server.on('request', async (req, res) => {
    if (req.headers.origin || req.method !== 'POST') return res.writeHead(404).end();
    if (req.url === `/${token}/health`) return res.writeHead(204).end();
    if (req.url !== `/${token}/release`) return res.writeHead(404).end();
    try {
      let targetId = '';
      for await (const chunk of req) {
        targetId += chunk.toString();
        if (targetId.length > 256) return res.writeHead(400).end();
      }
      if (!targetId) return res.writeHead(400).end();
      request({ method: 'maestro.release', params: { targetId } }, (result) => {
        res.writeHead(result.error ? 502 : 204).end();
      });
    } catch {
      res.destroy();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    if (req.headers.origin || req.url !== `/${token}/cdp` || browser) {
      socket.destroy();
      return;
    }
    cdp.handleUpgrade(req, socket, head, (client) => {
      browser = client;
      client.on('error', () => client.terminate());
      client.on('close', () => {
        if (!stopping && browser === client) {
          browser = undefined;
          send({ reset: true });
        }
      });
      client.on('message', (data) => {
        try {
          const message = JSON.parse(data.toString()) as ProtocolMessage;
          if (
            !Number.isSafeInteger(message.id) ||
            typeof message.method !== 'string' ||
            message.method.startsWith('maestro.')
          ) {
            client.close(1008);
            return;
          }
          request(message, (result) => {
            if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(result));
          });
        } catch {
          client.close(1003);
        }
      });
    });
  });

  let incoming = Buffer.alloc(0);
  const disconnected = new Promise<void>((resolve) => {
    process.stdin.on('end', resolve);
    process.stdin.on('error', resolve);
    process.stdout.on('error', resolve);
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
    process.stdin.on('data', (chunk: Buffer) => {
      try {
        incoming = Buffer.concat([incoming, chunk]);
        while (incoming.length >= 4) {
          const length = incoming.readUInt32LE();
          if (!length || length > 64 * 1024 * 1024)
            throw new Error('Invalid Chrome native message.');
          if (incoming.length < 4 + length) break;
          const message = JSON.parse(
            incoming.subarray(4, 4 + length).toString(),
          ) as ProtocolMessage;
          incoming = incoming.subarray(4 + length);
          if (message.id !== undefined) {
            const reply = pending.get(message.id);
            pending.delete(message.id);
            reply?.(message);
          } else if (browser?.readyState === WebSocket.OPEN) {
            browser.send(JSON.stringify(message));
          }
        }
      } catch {
        resolve();
      }
    });
  });

  try {
    await mkdir(chromeRelayDirectory(), { recursive: true, mode: 0o700 });
    await validateChromeRelayDirectory();
    const started = await withBrowserLock(chromeRelayDirectory(), async () => {
      const previous = await readChromeConnection();
      if (previous && (await chromeRelayRequest(previous, 'health'))) return false;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Chrome relay failed to start.');
      const temporary = `${connectionFile}.${process.pid}`;
      try {
        await writeFile(temporary, JSON.stringify({ port: address.port, token }), {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(temporary, connectionFile);
      } finally {
        await unlink(temporary).catch(() => {});
      }
      return true;
    });
    if (!started) {
      send({ error: 'Ateam is connected to another Chrome profile. Disconnect there first.' });
      return 1;
    }
    send({ ready: true });
    await disconnected;
    return 0;
  } finally {
    stopping = true;
    browser?.terminate();
    for (const reply of pending.values())
      reply({ error: { code: -32000, message: 'Chrome disconnected.' } });
    pending.clear();
    cdp.close();
    server.closeAllConnections();
    server.close();
    await withBrowserLock(chromeRelayDirectory(), async () => {
      const current = await readFile(connectionFile, 'utf8')
        .then(JSON.parse)
        .catch(() => undefined);
      if (current?.token === token) await unlink(connectionFile).catch(() => {});
    }).catch(() => {});
    await stopHarness(chromeHarnessDirectory(token));
  }
}

/** Stop the Browser Harness daemon created for this relay; never touch the legacy daemon. */
async function stopHarness(directory: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const socket = createConnection(join(directory, 'bu.sock'), () => {
      socket.write(JSON.stringify({ meta: 'shutdown' }) + '\n');
    });
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', () => socket.end());
    socket.on('close', resolve);
  });
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}

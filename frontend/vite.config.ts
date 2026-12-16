import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function readRawBody(req: IncomingMessage, maxBytes = 65_536): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function loadRootEnv(rootEnvPath: string): void {
  if (fs.existsSync(rootEnvPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(rootEnvPath);
  }
}

function spikeDevPlugin(): Plugin {
  const repoRoot = path.resolve(__dirname, '..');
  const rootEnvPath = path.join(repoRoot, '.env');
  const apiHandlerPath = path.join(repoRoot, 'api', 'primus-sign.ts');

  return {
    name: 'spike-dev-endpoints',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/primus-sign', async (req, res) => {
        loadRootEnv(rootEnvPath);
        try {
          const raw = req.method === 'POST' ? await readRawBody(req) : '';
          let parsedBody: unknown = raw;
          if (raw.length > 0) {
            try {
              parsedBody = JSON.parse(raw);
            } catch {
              parsedBody = raw;
            }
          }

          const mod = await server.ssrLoadModule(apiHandlerPath);
          const handler = mod.default as (
            r: IncomingMessage & { body?: unknown },
            s: ServerResponse & {
              status: (code: number) => ServerResponse;
              json: (payload: unknown) => void;
            }
          ) => Promise<void>;

          const reqWithBody = Object.assign(req, { body: parsedBody });
          const resAdapter = Object.assign(res, {
            status(code: number) {
              res.statusCode = code;
              return resAdapter;
            },
            json(payload: unknown) {
              if (!res.headersSent) {
                res.setHeader('Content-Type', 'application/json');
              }
              res.end(JSON.stringify(payload));
            },
          });

          await handler(reqWithBody, resAdapter);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : 'Local API middleware error',
            })
          );
        }
      });

      server.middlewares.use('/__spike/save-attestation', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }
        try {
          const raw = await readRawBody(req, 512_000);
          const parsed = JSON.parse(raw) as {
            kind?: string;
            fileName?: string;
            attestation?: unknown;
          };
          const payload = parsed.attestation !== undefined ? parsed.attestation : parsed;

          let relTarget: string;
          if (parsed.kind === 'kyc-raw') {
            relTarget = 'spike/local/kyc-binance-raw-attestation.json';
          } else if (parsed.kind === 'kyc-hashed') {
            const attDataRaw =
              payload && typeof payload === 'object' && 'data' in payload
                ? (payload as { data?: unknown }).data
                : null;
            if (typeof attDataRaw !== 'string') {
              throw new Error('Refusing fixture save: missing attestation data string.');
            }
            const parsedData = JSON.parse(attDataRaw) as Record<string, unknown>;
            const keys = Object.keys(parsedData);
            const hasHashedUserId = keys.some(
              (k) =>
                (k.startsWith('SHA256(') || k.startsWith('SHA256_EX(')) &&
                k.toLowerCase().includes('userid') &&
                typeof parsedData[k] === 'string' &&
                /^[0-9a-fA-F]{64}$/.test(parsedData[k] as string)
            );
            const hasRawUserId = keys.some(
              (k) => !k.startsWith('SHA256') && k.toLowerCase().includes('userid')
            );
            if (!hasHashedUserId || hasRawUserId) {
              throw new Error(
                `Refusing to save KYC proof under contracts/test/fixtures/: userId must be SHA256-hashed (got keys: ${keys.join(', ')}).`
              );
            }
            relTarget = 'contracts/test/fixtures/kyc-binance-attestation.json';
          } else if (parsed.kind === 'pnl-threshold') {
            const safeName =
              parsed.fileName === 'pnl-threshold-zero-attestation.json'
                ? 'pnl-threshold-zero-attestation.json'
                : 'pnl-threshold-attestation.json';
            relTarget = `contracts/test/fixtures/${safeName}`;
          } else if (parsed.kind === 'ownership') {
            relTarget = 'contracts/test/fixtures/ownership-attestation.json';
          } else {
            relTarget = 'contracts/test/fixtures/pnl-attestation.json';
          }

          const outPath = path.join(repoRoot, relTarget);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ saved: relTarget }));
        } catch (err) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : 'Failed to save attestation',
            })
          );
        }
      });
    },
  };
}

export default defineConfig({
  envDir: '..',
  plugins: [react(), spikeDevPlugin()],
  optimizeDeps: {
    include: ['@primuslabs/zktls-js-sdk'],
  },
  define: {
    global: 'globalThis',
  },
});

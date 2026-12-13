import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ClaudeRequestReader, createPaychi, createPgDb, loadConfig, migrate } from '@paychi/core';
import { createWebHandler } from './api.ts';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) throw new Error('DATABASE_URL is not set (see .env.example)');
const db = createPgDb(dbUrl);
await migrate(db);

// The website reads prices and plans; orders are created by the bot when the customer opens the start link.
// AI understands written requests (on when an Anthropic key is set, off with PAYCHI_AI_REQUESTS=off), within a daily cap.
// AI page reading stays in the bot: the public site only reads plans from structured sources, so visitors can't run up AI costs.
const aiRequestReader = process.env.ANTHROPIC_API_KEY && process.env.PAYCHI_AI_REQUESTS !== 'off' ? new ClaudeRequestReader() : null;
const paychi = createPaychi({ db, config: loadConfig(), aiRequestReader });
const handler = createWebHandler(paychi, {
  botUsername: process.env.BOT_USERNAME || 'paychi_bot',
  // Licensed files (the YekanBakh font) live outside git, in WEB_PRIVATE_STATIC on the server; see docs/website.md.
  staticDirs: [
    fileURLToPath(new URL('../public/', import.meta.url)),
    resolve(process.env.WEB_PRIVATE_STATIC || fileURLToPath(new URL('../../../private-static/', import.meta.url))) + '/',
    fileURLToPath(new URL('../../../site/', import.meta.url)),
  ],
  trustProxy: process.env.TRUST_PROXY === '1',
  ai: !!aiRequestReader,
  aiDailyCap: Number(process.env.PAYCHI_AI_DAILY_CAP || 2000),
  aiHintsPerMinute: Number(process.env.PAYCHI_AI_HINTS_PER_MINUTE || 10),
  gatewayToken: process.env.PAYCHI_GATEWAY_TOKEN || null,
});

const port = Number(process.env.WEB_PORT || 8080);
const server = createServer(handler);
server.listen(port, () => console.log(`Paychi web on :${port} (AI requests: ${aiRequestReader ? 'on' : 'off'})`));
const stop = () => server.close(async () => { await db.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

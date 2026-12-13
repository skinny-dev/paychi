import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ClaudePriceReader, ClaudeRequestReader, createPaychi, createPgDb, loadConfig, migrate } from '@paychi/core';
import { createWebHandler } from './api.ts';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) throw new Error('DATABASE_URL is not set (see .env.example)');
const db = createPgDb(dbUrl);
await migrate(db);

// The website reads prices and plans; orders are created by the bot when the customer opens the start link.
// Same AI switches as the bot: on when an Anthropic key is set, off per job with PAYCHI_AI_*=off.
const ai = !!process.env.ANTHROPIC_API_KEY;
const aiRequestReader = ai && process.env.PAYCHI_AI_REQUESTS !== 'off' ? new ClaudeRequestReader() : null;
const aiPriceReader = ai && process.env.PAYCHI_AI_PRICING !== 'off' ? new ClaudePriceReader() : null;
const paychi = createPaychi({ db, config: loadConfig(), aiRequestReader, aiPriceReader });
const handler = createWebHandler(paychi, {
  botUsername: process.env.BOT_USERNAME || 'paychi_bot',
  staticDirs: [fileURLToPath(new URL('../public/', import.meta.url)), fileURLToPath(new URL('../../../site/', import.meta.url))],
  trustProxy: process.env.TRUST_PROXY === '1',
  ai: !!aiRequestReader,
});

const port = Number(process.env.WEB_PORT || 8080);
const server = createServer(handler);
server.listen(port, () => console.log(`Paychi web on :${port} (AI requests: ${aiRequestReader ? 'on' : 'off'}, AI pricing: ${aiPriceReader ? 'on' : 'off'})`));
const stop = () => server.close(async () => { await db.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

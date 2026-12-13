import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createPaychi, createPgDb, loadConfig, migrate } from '@paychi/core';
import { createWebHandler } from './api.ts';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) throw new Error('DATABASE_URL is not set (see .env.example)');
const db = createPgDb(dbUrl);
await migrate(db);

// The website reads prices and plans; orders are created by the bot when the customer opens the start link.
const paychi = createPaychi({ db, config: loadConfig() });
const handler = createWebHandler(paychi, {
  botUsername: process.env.BOT_USERNAME || 'paychi_bot',
  staticDirs: [fileURLToPath(new URL('../public/', import.meta.url)), fileURLToPath(new URL('../../../site/', import.meta.url))],
  trustProxy: process.env.TRUST_PROXY === '1',
});

const port = Number(process.env.WEB_PORT || 8080);
const server = createServer(handler);
server.listen(port, () => console.log(`Paychi web on :${port}`));
const stop = () => server.close(async () => { await db.close(); process.exit(0); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

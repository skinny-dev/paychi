import { createPgDb } from './db.ts';
import { migrate } from './migrations.ts';
import { loadConfig } from '../config.ts';
import { createPaychi } from '../paychi.ts';
import { removeDemoData, seedDemoData } from './demo-data.ts';

// npm run demo:seed  -> about 100 completed demo orders (popular services in the bot and on the site)
// npm run demo:remove -> takes them back out
const db = createPgDb();
await migrate(db);
if (process.argv.includes('--remove')) {
  console.log(`Removed demo data: ${(await removeDemoData(db)).orders} orders`);
} else {
  const r = await seedDemoData(createPaychi({ db, config: loadConfig() }));
  console.log(`Loaded demo data: ${r.orders} orders across ${r.products} services`);
}
await db.close();

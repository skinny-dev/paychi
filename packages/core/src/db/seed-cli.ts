import { createPgDb } from './db.ts';
import { migrate } from './migrations.ts';
import { seedCatalog } from './seed.ts';

const db = createPgDb();
await migrate(db);
await seedCatalog(db);
console.log('Catalog seeded');
await db.close();

import { createPgDb } from './db.ts';
import { migrate } from './migrations.ts';

const db = createPgDb();
const applied = await migrate(db);
console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database is up to date');
await db.close();

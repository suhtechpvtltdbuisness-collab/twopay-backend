/**
 * Local development database: a single-node replica set on 127.0.0.1:27017 with data in
 * .data/mongo. Downloads a MongoDB binary on first run. Not for production.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const dbPath = resolve('.data/mongo');
mkdirSync(dbPath, { recursive: true });

const replSet = await MongoMemoryReplSet.create({
  replSet: { name: 'rs0', storageEngine: 'wiredTiger' },
  instanceOpts: [{ port: 27017, dbPath }],
});
console.log('MongoDB replica set ready: mongodb://127.0.0.1:27017/twopay?replicaSet=rs0');
console.log('Press Ctrl+C to stop. Data is kept in .data/mongo');

const stop = async () => {
  await replSet.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

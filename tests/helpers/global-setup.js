import { MongoMemoryReplSet } from 'mongodb-memory-server';

/** One throwaway replica set per test run, never the developer's database. */
export default async function globalSetup() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  process.env.TEST_MONGODB_URI = replSet.getUri('twopay_test');
  globalThis.__REPLSET__ = replSet;
}

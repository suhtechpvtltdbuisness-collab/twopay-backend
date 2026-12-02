import { createStore } from '../../src/database/store.js';
import { connectTestDependencies, disconnectTestDependencies } from '../helpers/test-app.js';

beforeAll(connectTestDependencies);
afterAll(disconnectTestDependencies);

const store = createStore('store-test:');
const many = (n, action) => Promise.all(Array.from({ length: n }, action));

describe('MongoDB key-value store', () => {
  it('counts every parallel hit exactly once', async () => {
    const hits = await many(20, () => store.increment('parallel', 60));
    expect(hits.map((h) => h.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('lets only one parallel caller claim a key', async () => {
    const claims = await many(10, () => store.setIfAbsent('claim', '1', 60));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('hands a value to only one parallel taker', async () => {
    await store.set('once', 'secret', 60);
    const taken = await many(10, () => store.take('once'));
    expect(taken.filter(Boolean)).toEqual(['secret']);
  });

  it('treats expired entries as absent before MongoDB removes them', async () => {
    await store.set('old', 'value', -1);
    await store.increment('old-count', -1);
    expect(await store.get('old')).toBeNull();
    expect(await store.take('old')).toBeNull();
    expect(await store.setIfAbsent('old', 'new', 60)).toBe(true);
    expect((await store.increment('old-count', 60)).count).toBe(1);
  });

  it('keeps the first expiry while counting', async () => {
    const first = await store.increment('window', 60);
    const second = await store.increment('window', 3600);
    expect(second.expiresAt).toEqual(first.expiresAt);
    expect(await store.ttl('window')).toBeLessThanOrEqual(60);
  });
});

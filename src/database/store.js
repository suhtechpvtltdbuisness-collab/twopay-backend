import mongoose from 'mongoose';

const entrySchema = new mongoose.Schema(
  { _id: String, value: mongoose.Schema.Types.Mixed, expiresAt: { type: Date, required: true } },
  { collection: 'ephemeral_entries', versionKey: false },
);
entrySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const Entry = mongoose.model('EphemeralEntry', entrySchema);

const DUPLICATE_KEY = 11000;
const after = (seconds) => new Date(Date.now() + seconds * 1000);
const live = (_id) => ({ _id, expiresAt: { $gt: new Date() } });

/**
 * Short-lived values and counters. MongoDB removes expired documents only periodically,
 * so every read also checks `expiresAt`. The native collection is used for atomic updates.
 */
export function createStore(prefix = '') {
  const id = (key) => `${prefix}${key}`;
  const entries = () => Entry.collection;

  return {
    async set(key, value, ttlSeconds) {
      await entries().updateOne({ _id: id(key) }, { $set: { value, expiresAt: after(ttlSeconds) } }, { upsert: true });
    },

    /** False when a live entry already exists. */
    async setIfAbsent(key, value, ttlSeconds) {
      try {
        await entries().updateOne(
          { _id: id(key), expiresAt: { $lte: new Date() } },
          { $set: { value, expiresAt: after(ttlSeconds) } },
          { upsert: true },
        );
        return true;
      } catch (error) {
        if (error.code === DUPLICATE_KEY) return false;
        throw error;
      }
    },

    async get(key) {
      return (await entries().findOne(live(id(key))))?.value ?? null;
    },

    /** Reads and removes in one step, so only one caller receives the value. */
    async take(key) {
      return (await entries().findOneAndDelete(live(id(key))))?.value ?? null;
    },

    async del(key) {
      await entries().deleteOne({ _id: id(key) });
    },

    /** Adds one. The expiry is fixed by the first hit; an expired counter starts again. */
    async increment(key, ttlSeconds) {
      const alive = { $gt: ['$expiresAt', new Date()] };
      const update = () =>
        entries().findOneAndUpdate(
          { _id: id(key) },
          [
            {
              $set: {
                value: { $cond: [alive, { $add: ['$value', 1] }, 1] },
                expiresAt: { $cond: [alive, '$expiresAt', after(ttlSeconds)] },
              },
            },
          ],
          { upsert: true, returnDocument: 'after' },
        );
      // Two first hits can race to insert; the loser finds the document on retry.
      const entry = await update().catch((error) => {
        if (error.code !== DUPLICATE_KEY) throw error;
        return update();
      });
      return { count: entry.value, expiresAt: entry.expiresAt };
    },

    async decrement(key) {
      await entries().updateOne(live(id(key)), { $inc: { value: -1 } });
    },

    async expire(key, ttlSeconds) {
      await entries().updateOne(live(id(key)), { $set: { expiresAt: after(ttlSeconds) } });
    },

    /** Whole seconds left, at least 1. */
    async ttl(key) {
      const entry = await entries().findOne(live(id(key)));
      return entry ? Math.max(Math.ceil((entry.expiresAt - Date.now()) / 1000), 1) : 1;
    },
  };
}

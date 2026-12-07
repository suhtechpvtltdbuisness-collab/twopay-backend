import mongoose from 'mongoose';

const Counter = mongoose.model('Counter', new mongoose.Schema({ _id: String, seq: Number }, { versionKey: false }));

const PREFIXES = new WeakMap();

/** Atomic and outside any transaction, so a failed save leaves a gap but never a duplicate. */
async function nextCode({ prefix, pad }) {
  const counter = await Counter.findOneAndUpdate(
    { _id: prefix },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return `${prefix}-${String(counter.seq).padStart(pad, '0')}`;
}

/** Schema plugin: a short readable `code` (for example RTR-001) assigned when a record is created. */
export function readableCode(schema, { prefix, pad = 3 }) {
  schema.add({ code: { type: String, unique: true, sparse: true } });
  PREFIXES.set(schema, { prefix, pad });
  schema.pre('save', async function assignCode() {
    if (this.isNew && !this.code) this.code = await nextCode({ prefix, pad });
  });
}

/** Gives a code to records created before codes existed. Safe to repeat. */
export async function backfillCodes(model) {
  const options = PREFIXES.get(model.schema);
  const missing = await model
    .find({ code: mongoose.trusted({ $exists: false }) })
    .sort({ createdAt: 1 })
    .select('_id');
  for (const { _id } of missing) {
    await model.updateOne({ _id }, { code: await nextCode(options) });
  }
  return missing.length;
}

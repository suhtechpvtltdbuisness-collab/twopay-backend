import { BillerCatalogue } from './bill.model.js';

const KEY = 'billavenue';

export const createCatalogueCache = (store) => ({
  async read() {
    const saved = await BillerCatalogue.findById(KEY).lean();
    return saved ? { billers: saved.billers, syncedAt: saved.syncedAt.getTime() } : null;
  },
  write: (billers) => BillerCatalogue.updateOne({ _id: KEY }, { billers, syncedAt: new Date() }, { upsert: true }),
  // At most one attempt every two hours, well inside the daily limit even when calls fail.
  claimSync: () => store.setIfAbsent('billers:sync', 1, 2 * 60 * 60),
});

import mongoose from 'mongoose';

mongoose.set('strictQuery', true);
// Wraps query filter values in $eq so user input cannot become a query operator.
// Operators written by this codebase must therefore be wrapped in mongoose.trusted().
mongoose.set('sanitizeFilter', true);

export async function connectMongo(uri, logger) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  if (!(await supportsTransactions())) {
    await mongoose.disconnect();
    throw new Error('MongoDB must be a replica set or sharded cluster: transactions are required.');
  }
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
  logger.info('MongoDB connected');
}

async function supportsTransactions() {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  return Boolean(hello.setName) || hello.msg === 'isdbgrid';
}

/** Builds indexes before traffic arrives, so unique constraints are already enforced. */
export async function ensureIndexes() {
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

export async function pingMongo() {
  if (mongoose.connection.readyState !== 1) throw new Error('MongoDB is not connected');
  await mongoose.connection.db.admin().command({ ping: 1 });
}

export async function disconnectMongo() {
  // A deliberate disconnect is not worth a warning.
  mongoose.connection.removeAllListeners('disconnected');
  await mongoose.disconnect();
}

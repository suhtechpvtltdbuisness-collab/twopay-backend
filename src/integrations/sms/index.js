/**
 * SMS adapter: { send({ to, message }) }. Returns null when no provider is configured,
 * and callers then answer 503. No real vendor is integrated yet.
 */
export function createSmsSender(env) {
  if (env.SMS_PROVIDER !== 'console' || env.NODE_ENV === 'production') return null;
  return {
    async send({ to, message }) {
      // Written directly to stdout on purpose: this is the "delivery" for local development.
      process.stdout.write(`\n[DEV SMS - not delivered] to ${to}: ${message}\n`);
    },
  };
}

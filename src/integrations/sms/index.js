/**
 * SMS adapter: { send({ to, message, templateId? }) }. Returns null when no provider is configured,
 * and callers then answer 503.
 *  - "console": prints to stdout, development only.
 *  - "ping4sms": Satzilio (STPL) HTTP API. India DLT rules apply: the text must match the registered
 *    template and `templateId` must be that template's ID, or the operator drops the message.
 */
export function createSmsSender(env, { fetchImpl = globalThis.fetch } = {}) {
  if (env.SMS_PROVIDER === 'ping4sms') {
    return {
      async send({ to, message, templateId }) {
        const query = new URLSearchParams({
          key: env.SMS_API_KEY,
          route: env.SMS_ROUTE ?? '2',
          sender: env.SMS_SENDER_ID,
          number: String(to).replace(/^\+?91/, ''),
          sms: message,
          ...(templateId ? { templateid: templateId } : {}),
        });
        const response = await fetchImpl(`https://site.ping4sms.com/api/smsapi?${query}`, { signal: AbortSignal.timeout(10_000) });
        const body = await response.text();
        if (!response.ok) throw new Error(`SMS gateway answered ${response.status}`);
        return body;
      },
    };
  }
  if (env.SMS_PROVIDER !== 'console' || env.NODE_ENV === 'production') return null;
  return {
    async send({ to, message }) {
      // Written directly to stdout on purpose: this is the "delivery" for local development.
      process.stdout.write(`\n[DEV SMS - not delivered] to ${to}: ${message}\n`);
    },
  };
}

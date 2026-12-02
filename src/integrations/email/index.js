/** Email adapter: { send({ to, subject, text }) }, or null when no provider is configured. */
export function createEmailSender(env) {
  if (env.EMAIL_PROVIDER !== 'console' || env.NODE_ENV === 'production') return null;
  return {
    async send({ to, subject, text }) {
      process.stdout.write(`\n[DEV EMAIL - not delivered] to ${to}\nSubject: ${subject}\n${text}\n`);
    },
  };
}

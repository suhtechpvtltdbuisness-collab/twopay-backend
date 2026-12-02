import { randomToken, sha256 } from '../../common/utils/crypto.js';
import { Partner } from './partner.model.js';

/**
 * Partner emails. Every function reports whether the email was handed to the provider, and
 * never throws: the decision it announces has already been committed.
 * Phase 6 moves delivery to a queue with retries.
 */
export function createPartnerNotifications({ env, logger, email }) {
  async function send(to, subject, text) {
    if (!email) {
      logger.warn({ subject }, 'No email provider: partner notification not sent');
      return false;
    }
    try {
      await email.send({ to, subject, text });
      return true;
    } catch (err) {
      logger.error({ err, subject }, 'Partner notification failed');
      return false;
    }
  }

  return {
    /** Issues a fresh single-use link. The partner chooses a password; nobody else ever knows it. */
    async activation(partner) {
      if (!email) {
        logger.warn('No email provider: partner activation link not sent');
        return false;
      }
      const token = randomToken(32);
      try {
        await Partner.updateOne(
          { _id: partner._id },
          {
            passwordResetHash: sha256(token),
            passwordResetExpiresAt: new Date(Date.now() + env.PARTNER_ACTIVATION_TTL_HOURS * 3_600_000),
          },
        );
      } catch (err) {
        logger.error({ err }, 'Could not create partner activation link');
        return false;
      }
      return send(
        partner.email,
        'Activate your partner account',
        `Your partner account is approved.\nUsername: ${partner.username}\n` +
          `Set your password within ${env.PARTNER_ACTIVATION_TTL_HOURS} hours: ${env.B2B_PASSWORD_RESET_URL}#token=${token}`,
      );
    },

    rejected: (applicant) =>
      send(
        applicant.email,
        'Your partner application',
        'We are unable to approve your partner application. Contact support for details.',
      ),

    emailChanged: (oldAddress) =>
      send(
        oldAddress,
        'Your account email was changed',
        'The email address on your partner account was changed. If you did not ask for this, contact support now.',
      ),
  };
}

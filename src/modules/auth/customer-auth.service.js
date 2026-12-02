import { durationSeconds } from '../../config/env.js';
import { AppError } from '../../common/errors/app-error.js';
import { Customer } from '../customers/customer.model.js';

export function createCustomerAuthService({ env, otp, sessions, audit }) {
  return {
    /** Signs in an existing customer, or creates the account on first successful verification. */
    async verifyAndSignIn(input, meta) {
      const record = await otp.verify(input);
      const result = await Customer.findOneAndUpdate(
        { phone: record.phone },
        {
          $set: { lastLoginAt: new Date() },
          $setOnInsert: {
            countryCode: record.countryCode,
            mobile: record.mobile,
            status: 'ACTIVE',
            termsAcceptedAt: record.termsAcceptedAt,
          },
        },
        { upsert: true, returnDocument: 'after', includeResultMetadata: true },
      );
      const customer = result.value;
      const isNewCustomer = !result.lastErrorObject.updatedExisting;
      if (customer.status !== 'ACTIVE') throw new AppError('ACCOUNT_DISABLED');

      const tokens = await sessions.create({
        audience: 'b2c',
        userId: customer._id,
        ttlSeconds: durationSeconds(env.JWT_REFRESH_EXPIRES_IN),
        persistent: true,
        meta,
      });
      await audit.recordSafe({
        actorType: 'B2C',
        actorId: customer._id,
        action: isNewCustomer ? 'AUTH_REGISTERED' : 'AUTH_LOGIN',
        ...meta,
      });
      return { customer, tokens, isNewCustomer };
    },
  };
}

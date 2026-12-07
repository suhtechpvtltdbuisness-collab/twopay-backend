import mongoose from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { IST, istDays } from '../../common/utils/ist-days.js';
import { paginate } from '../../common/utils/paginate.js';
import { adminEntry } from '../audit-logs/audit.service.js';
import { Partner } from '../partners/partner.model.js';
import { scopedPartnerIds, scopeFor } from '../partners/partner.scope.js';
import { Wallet, WalletEntry } from './wallet.model.js';

// A suspended retailer cannot be paid, but money can still be taken back.
const ALLOWED_STATUS = { CREDIT: ['ACTIVE'], DEBIT: ['ACTIVE', 'SUSPENDED'] };

const entryNotFound = () => new AppError('NOT_FOUND', { message: 'Transaction not found' });

export function createWalletService({ audit }) {
  /** Restricts a query to the retailers this administrator may see. */
  async function scope(actor, field = 'partner') {
    const ids = await scopedPartnerIds(actor);
    return ids ? { [field]: mongoose.trusted({ $in: ids }) } : {};
  }

  async function findPartner(actor, id, session) {
    const partner = await Partner.findOne({ _id: id, ...scopeFor(actor) }).session(session ?? null);
    if (!partner) throw new AppError('NOT_FOUND', { message: 'Retailer not found' });
    return partner;
  }

  /** The earlier result of a repeated request, or null if this key is new. */
  async function replay(key, input) {
    const entry = await WalletEntry.findOne({ idempotencyKey: key });
    if (!entry) return null;
    const same =
      String(entry.partner) === input.partnerId &&
      entry.type === input.type &&
      entry.amountPaise === input.amountPaise &&
      entry.reference === input.reference;
    if (!same) {
      throw new AppError('DUPLICATE_RESOURCE', { message: 'This idempotencyKey was used for a different request' });
    }
    return entry;
  }

  /** The only place a balance changes: always together with its ledger and audit entries. */
  async function write(actor, input, key, meta) {
    const { partnerId, type, amountPaise, reference } = input;
    let entry;
    await mongoose.connection.transaction(async (session) => {
      const partner = await findPartner(actor, partnerId, session);
      if (!ALLOWED_STATUS[type].includes(partner.status)) {
        throw new AppError('INVALID_STATUS_TRANSITION', { message: `Not allowed while the retailer is ${partner.status}` });
      }
      const options = { session, returnDocument: 'after' };
      const wallet =
        type === 'CREDIT'
          ? await Wallet.findOneAndUpdate(
              { partner: partner._id },
              { $inc: { balancePaise: amountPaise } },
              { ...options, upsert: true },
            )
          : await Wallet.findOneAndUpdate(
              { partner: partner._id, balancePaise: mongoose.trusted({ $gte: amountPaise }) },
              { $inc: { balancePaise: -amountPaise } },
              options,
            );
      if (!wallet) throw new AppError('INSUFFICIENT_BALANCE');

      entry = new WalletEntry({
        partner: partner._id,
        retailerName: partner.agencyName,
        type,
        amountPaise,
        balanceAfterPaise: wallet.balancePaise,
        reference,
        createdBy: actor.account._id,
        idempotencyKey: key,
      });
      await entry.save({ session });
      const action = type === 'CREDIT' ? 'WALLET_CREDITED' : 'WALLET_DEBITED';
      await audit.record(
        adminEntry(actor, meta, action, 'Partner', partner._id, { transaction: entry.code, amountPaise }),
        { session },
      );
    });
    return entry;
  }

  return {
    async post(actor, { idempotencyKey, ...input }, meta) {
      await findPartner(actor, input.partnerId);
      const key = `${actor.account._id}:${idempotencyKey}`;
      const earlier = await replay(key, input);
      if (earlier) return earlier;
      try {
        return await write(actor, input, key, meta);
      } catch (error) {
        if (error.code !== 11000) throw error;
        // Lost a race: either the same request twice, or two first credits creating the wallet.
        return (await replay(key, input)) ?? write(actor, input, key, meta);
      }
    },

    async list(actor, { type, status, partnerId, ...query }) {
      const allowed = await scope(actor);
      return paginate(WalletEntry, query, {
        filter: {
          ...(type ? { type } : {}),
          ...(status ? { status } : {}),
          // $and, so asking for one retailer can never replace the scope.
          ...(partnerId ? { $and: [{ partner: partnerId }, allowed] } : allowed),
        },
        searchFields: ['code', 'reference', 'retailerName'],
      });
    },

    async get(actor, id) {
      const entry = await WalletEntry.findOne({ _id: id, ...(await scope(actor)) });
      if (!entry) throw entryNotFound();
      return entry;
    },

    async forPartner(actor, partnerId) {
      const partner = await findPartner(actor, partnerId);
      const [wallet, recent] = await Promise.all([
        Wallet.findOne({ partner: partner._id }),
        WalletEntry.find({ partner: partner._id }).sort({ createdAt: -1, _id: -1 }).limit(10),
      ]);
      return { balancePaise: wallet?.balancePaise ?? 0, recent };
    },

    /** Balance, totals and one point per day. Aggregations skip casting, so ids stay ObjectIds. */
    async summary(actor, count) {
      const ids = await scopedPartnerIds(actor);
      const match = ids ? { partner: { $in: ids } } : {};
      const { since, days } = istDays(count);
      const [balances, rows] = await Promise.all([
        Wallet.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$balancePaise' } } }]),
        WalletEntry.aggregate([
          { $match: { ...match, createdAt: mongoose.trusted({ $gte: since }) } },
          {
            $group: {
              _id: {
                day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: IST } },
                type: '$type',
                status: '$status',
              },
              count: { $sum: 1 },
              amountPaise: { $sum: '$amountPaise' },
            },
          },
        ]),
      ]);

      const series = days.map((date) => ({
        date,
        successful: 0,
        pending: 0,
        failed: 0,
        creditPaise: 0,
        debitPaise: 0,
        balancePaise: 0,
      }));
      const byDate = new Map(series.map((point) => [point.date, point]));
      for (const { _id, count: total, amountPaise } of rows) {
        const point = byDate.get(_id.day);
        if (!point) continue;
        point[_id.status.toLowerCase()] += total;
        if (_id.status === 'SUCCESSFUL') point[_id.type === 'CREDIT' ? 'creditPaise' : 'debitPaise'] += amountPaise;
      }

      const balancePaise = balances[0]?.total ?? 0;
      // Walk backwards from today's balance to find each day's closing balance.
      let closing = balancePaise;
      for (const point of [...series].reverse()) {
        point.balancePaise = closing;
        closing -= point.creditPaise - point.debitPaise;
      }
      const sum = (key) => series.reduce((total, point) => total + point[key], 0);
      return { balancePaise, creditPaise: sum('creditPaise'), debitPaise: sum('debitPaise'), series };
    },
  };
}

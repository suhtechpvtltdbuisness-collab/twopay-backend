/*
 * BillAvenue (Bharat Connect) adapter, JSON variant of API document v2.8.7.
 * Not yet run against BillAvenue: that needs a whitelisted server IP.
 * Encryption matches BillAvenue's PHP samples: AES-128-CBC, key = MD5 of the working key (raw bytes),
 * and a fixed IV of bytes 0x00..0x0f, that is BILLAVENUE_IV=000102030405060708090a0b0c0d0e0f.
 */
import { createCipheriv, createDecipheriv, createHash, randomInt } from 'node:crypto';
import { AppError } from '../../common/errors/app-error.js';
import { categoryId } from './catalogue.js';

const TIMEOUT_MS = 300_000;
const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const keyOf = (workingKey) => createHash('md5').update(workingKey).digest();

export function encrypt(text, workingKey, ivHex) {
  const cipher = createCipheriv('aes-128-cbc', keyOf(workingKey), Buffer.from(ivHex, 'hex'));
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('hex');
}

export function decrypt(hex, workingKey, ivHex) {
  const decipher = createDecipheriv('aes-128-cbc', keyOf(workingKey), Buffer.from(ivHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8');
}

/** 35 characters: 27 random, then YDDDhhmm in Indian time. */
export function newRequestId(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const day = Math.floor((ist - Date.UTC(ist.getUTCFullYear(), 0, 0)) / 86_400_000);
  const stamp = `${ist.getUTCFullYear() % 10}${String(day).padStart(3, '0')}${ist.toISOString().slice(11, 16).replace(':', '')}`;
  return Array.from({ length: 27 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('') + stamp;
}

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const yes = (value) => String(value).toLowerCase() === 'true';
const requirement = (value) => (['MANDATORY', 'OPTIONAL'].includes(String(value).toUpperCase()) ? String(value).toUpperCase() : 'NOT_SUPPORTED');
const EXACTNESS = { exact: 'EXACT', 'exact and above': 'EXACT_AND_ABOVE', 'exact and below': 'EXACT_AND_BELOW' };

/** Finds every object that has `key`, because the nesting differs between responses. */
function collect(node, key, found = []) {
  if (Array.isArray(node)) node.forEach((child) => collect(child, key, found));
  else if (node && typeof node === 'object') {
    if (key in node) found.push(node);
    else Object.values(node).forEach((child) => collect(child, key, found));
  }
  return found;
}

export function toBiller(raw) {
  const ccf = raw.interchangeFeeCCF1;
  const percentFee = Number(ccf?.percentFee ?? 0);
  const flatFeePaise = Number(ccf?.flatFee ?? 0);
  return {
    id: raw.billerId,
    name: raw.billerName,
    categoryName: raw.billerCategory,
    category: categoryId(raw.billerCategory),
    adhoc: yes(raw.billerAdhoc),
    fetch: requirement(raw.billerFetchRequiremet),
    validation: requirement(raw.billerSupportBillValidation),
    exactness: EXACTNESS[String(raw.billerPaymentExactness ?? '').toLowerCase()] ?? null,
    hasPlans: requirement(raw.planMdmRequirement) !== 'NOT_SUPPORTED',
    ccf1: percentFee || flatFeePaise ? { percentFee, flatFeePaise } : null,
    inputs: collect(raw.billerInputParams, 'paramName').map((p) => ({
      name: p.paramName,
      type: p.dataType ?? 'ALPHANUMERIC',
      optional: yes(p.isOptional),
      minLength: Number(p.minLength ?? 0),
      maxLength: Number(p.maxLength ?? 100),
      pattern: p.regEx || null,
      options: p.values ? String(p.values).split(',') : [],
      visible: p.visibility === undefined || yes(p.visibility),
    })),
    paymentModes: [...collect(raw.billerPaymentModes, 'paymentModeName'), ...collect(raw.billerPaymentModes, 'paymentMode')].map(
      (m) => ({ name: m.paymentModeName ?? m.paymentMode, minPaise: Number(m.minAmount ?? 0), maxPaise: Number(m.maxAmount ?? 0) }),
    ),
  };
}

const rejected = (body) => {
  const messages = collect(body, 'errorMessage').map((e) => e.errorMessage);
  return new AppError('BILLER_REJECTED', { message: messages.join('; ') || body?.responseReason || body?.complaintResponseReason || undefined });
};

export function createBillAvenue(env, { cache, logger, http = fetch }) {
  async function call(path, payload, { requestId = newRequestId(), version = '1.0', asBody = false } = {}) {
    const encRequest = encrypt(JSON.stringify(payload), env.BILLAVENUE_WORKING_KEY, env.BILLAVENUE_IV);
    const url = new URL(`${env.BILLAVENUE_BASE_URL.replace(/\/$/, '')}/${path}`);
    url.search = new URLSearchParams({
      accessCode: env.BILLAVENUE_ACCESS_CODE,
      requestId,
      ver: version,
      instituteId: env.BILLAVENUE_INSTITUTE_ID,
      ...(asBody ? {} : { encRequest }),
    });
    try {
      const response = await http(url, {
        method: 'POST',
        ...(asBody ? { body: encRequest, headers: { 'Content-Type': 'text/plain' } } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = (await response.text()).trim();
      const plain = /^[0-9a-f]+$/i.test(text) ? decrypt(text, env.BILLAVENUE_WORKING_KEY, env.BILLAVENUE_IV) : text;
      return JSON.parse(plain);
    } catch (error) {
      // Only the endpoint and error name: the URL carries the access code.
      logger.error({ path, requestId, reason: error.name }, 'BillAvenue call failed');
      throw new AppError('SERVICE_UNAVAILABLE', { message: 'The bill payment network did not answer' });
    }
  }

  async function ok(path, payload, options) {
    const body = await call(path, payload, options);
    if ((body.responseCode ?? body.complaintResponseCode) !== '000') throw rejected(body);
    return body;
  }

  const inputParams = (params) => ({ input: params.map(({ name, value }) => ({ paramName: name, paramValue: value })) });
  const info = (node) => collect(node, 'infoName').map((i) => ({ name: i.infoName, value: i.infoValue }));
  const base = ({ biller, params, mobile, device }) => ({
    agentId: env.BILLAVENUE_AGENT_ID,
    agentDeviceInfo: { initChannel: 'INT', ip: device.ip, mac: env.BILLAVENUE_DEVICE_MAC },
    customerInfo: { customerMobile: mobile, customerEmail: '', customerAdhaar: '', customerPan: '' },
    billerId: biller.id,
    inputParams: inputParams(params),
  });

  return {
    isMock: false,
    isSandbox: new URL(env.BILLAVENUE_BASE_URL).hostname.startsWith('stg'),
    channel: 'INT',
    agentId: env.BILLAVENUE_AGENT_ID,

    /** Biller Info allows only 15 calls a day, so the answer is kept in the database. */
    async billers() {
      const saved = await cache.read();
      if (saved && Date.now() - saved.syncedAt < CATALOGUE_TTL_MS) return saved.billers;
      if (!(await cache.claimSync())) return saved?.billers ?? [];
      try {
        const body = await ok('extMdmCntrl/mdmRequestNew/json', { billerId: env.BILLAVENUE_BILLER_IDS }, { asBody: true });
        const billers = list(body.biller).map(toBiller);
        await cache.write(billers);
        return billers;
      } catch (error) {
        if (saved) return saved.billers;
        throw error;
      }
    },

    async plans(billerId) {
      const body = await ok('extPlanMDM/planMdmRequest/json', { billerId: [billerId] });
      return list(body.planDetails).map((p) => ({
        id: String(p.planId),
        category: p.categoryType ?? '',
        name: `Rs ${p.amountInRupees}`,
        amountPaise: Math.round(Number(p.amountInRupees) * 100),
        description: p.planDesc ?? '',
      }));
    },

    async fetch(request) {
      const body = await ok('extBillCntrl/billFetchRequest/json', base(request), { requestId: request.requestId });
      const bill = body.billerResponse ?? {};
      return {
        bill: {
          customerName: bill.customerName ?? null,
          billNumber: bill.billNumber ?? null,
          billDate: bill.billDate ?? null,
          billPeriod: bill.billPeriod ?? null,
          dueDate: bill.dueDate ?? null,
          amountPaise: Number(bill.billAmount),
          amountOptions: collect(bill.amountOptions, 'amountName').map((o) => ({ name: o.amountName, amountPaise: Number(o.amountValue) })),
        },
        additionalInfo: info(body.additionalInfo),
        // Bill Pay must send these two blocks back exactly as received.
        raw: { billerResponse: body.billerResponse, additionalInfo: body.additionalInfo },
      };
    },

    async validate({ biller, params, requestId }) {
      const body = await ok(
        'extBillValCntrl/billValidationRequest/json',
        { agentId: env.BILLAVENUE_AGENT_ID, billerId: biller.id, inputParams: inputParams(params) },
        { requestId },
      );
      return { additionalInfo: info(body.additionalInfo), raw: {} };
    },

    /** Call only after the customer's money has been collected. */
    async pay(request) {
      const { requestId, raw = {}, amountPaise, ccf1Paise, amountTags = [], payment, remitterName, adhoc, quickPay } = request;
      const parts = base(request);
      const body = await call(
        'extBillPayCntrl/billPayRequest/json',
        {
          ...parts,
          billerAdhoc: adhoc,
          customerInfo: { ...parts.customerInfo, REMITTER_NAME: remitterName },
          ...raw,
          paymentRefId: payment.referenceId,
          amountInfo: {
            amount: String(amountPaise),
            currency: '356',
            custConvFee: '0',
            ...(ccf1Paise ? { CCF1: String(ccf1Paise) } : {}),
            amountTags: amountTags.map((t) => ({ tagName: t.name, tagValue: String(t.amountPaise) })),
          },
          paymentMethod: { paymentMode: payment.mode, quickPay: quickPay ? 'Y' : 'N', splitPay: 'N' },
          paymentInfo: { info: [{ infoName: 'Payment Account Info', infoValue: payment.accountInfo }] },
        },
        { requestId },
      );
      const awaited = /awaited|pending/i.test(`${body.responseReason} ${body.txnStatus ?? ''}`);
      return {
        status: awaited ? 'PENDING' : body.responseCode === '000' ? 'SUCCESS' : 'FAILED',
        txnRefId: body.txnRefId ?? null,
        approvalRefNumber: body.approvalRefNumber ?? null,
        reason: body.responseCode === '000' ? null : rejected(body).message,
      };
    },

    async status(requestId) {
      const body = await ok('transactionStatus/fetchInfo/json', { trackingType: 'REQUEST_ID', trackingValue: requestId });
      const txn = list(body.txnList)[0] ?? {};
      const state = String(txn.txnStatus ?? '').toUpperCase();
      return {
        status: state === 'SUCCESS' ? 'SUCCESS' : ['FAILURE', 'FAILED', 'REFUND'].includes(state) ? 'FAILED' : 'PENDING',
        txnRefId: txn.txnReferenceId ?? null,
        approvalRefNumber: txn.approvalRefNumber ?? null,
      };
    },

    async complain({ txnRefId, description, disposition }) {
      const body = await ok(
        'extComplaints/register/json',
        { complaintType: 'Transaction', txnRefId, complainDesc: description, complaintDisposition: disposition },
        { version: '2.0' },
      );
      return { complaintId: body.complaintId, assignedTo: body.complaintAssigned || null };
    },

    async track(complaintId) {
      const body = await ok('extComplaints/track/json', { complaintId }, { version: '2.0' });
      return { status: body.complaintStatus, remarks: body.complaintRemarks ?? null, assignedTo: body.complaintAssigned || null };
    },
  };
}

import { evaluateRisk } from './showcaseFraudRules.js';
import { getState, mutate, nextId, reference, sixDigitCode } from './showcaseStore.js';
import {
  delay,
  fail,
  requireCustomer,
  reservedAmount,
  transactionView,
  customerOf,
  audit,
  notify,
  settleApproved,
  settleBlocked,
} from './core.js';

const DUPLICATE_WINDOW_MS = 60000;
const VERIFICATION_VALIDITY_MS = 10 * 60000;
const MAX_ATTEMPTS = 3;

function raiseAlert(txn, evaluation, status) {
  let created;
  mutate((state) => {
    created = {
      id: nextId('alert'),
      reference: reference('ALT'),
      transactionId: txn.id,
      riskLevel: evaluation.level,
      riskScore: evaluation.score,
      reason: evaluation.reason,
      status,
      createdAt: new Date().toISOString(),
    };
    state.alerts.unshift(created);
  });
  audit('FRAUD_ALERT_RAISED', 'FraudAlert', created.reference,
    `Alert raised for transaction ${txn.reference} at risk ${evaluation.level}`);
  return created;
}

/** Also used by the fraud-review module when a case is opened outside the transfer flow. */
export function openCase(alert, txn, remarks) {
  let created;
  mutate((state) => {
    created = {
      id: nextId('fraudCase'),
      reference: reference('CSE'),
      alertId: alert.id,
      status: 'OPEN',
      assignedTo: null,
      remarks: remarks || null,
      decidedBy: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      closedAt: null,
    };
    state.cases.unshift(created);
  });
  audit('FRAUD_CASE_OPENED', 'FraudCase', created.reference,
    `Case opened for transaction ${txn.reference}`);
  return created;
}

/** Fund transfers, transaction history/detail, and the verification-code challenge flow. */
export default {
  transfer(payload) {
    const user = requireCustomer();
    const state = getState();
    const amount = Number(payload.amount);
    const destination = (payload.destinationAccountNumber || '').trim();

    if (payload.idempotencyKey) {
      const existing = state.transactions.find((t) => t.idempotencyKey === payload.idempotencyKey);
      if (existing) {
        return delay(transactionView(existing));
      }
    }

    const source = state.accounts.find(
      (a) => a.accountNumber === (payload.sourceAccountNumber || '').trim() && a.customerId === user.customerId
    );
    if (!source) {
      return fail(404, 'NOT_FOUND', 'Source account was not found.');
    }
    if (source.status !== 'ACTIVE') {
      return fail(422, 'ACCOUNT_NOT_ACTIVE',
        `This account is ${source.status.toLowerCase()} and cannot be used for transfers.`);
    }
    if (source.accountNumber === destination) {
      return fail(422, 'SAME_ACCOUNT_TRANSFER', 'You cannot transfer money to the same account.');
    }
    if (!Number.isFinite(amount) || amount < 1) {
      return fail(400, 'VALIDATION_FAILED', 'Some of the information you entered is not valid.', {
        amount: 'Amount must be at least 1.00',
      });
    }

    if (!payload.idempotencyKey) {
      const since = Date.now() - DUPLICATE_WINDOW_MS;
      const duplicate = state.transactions.find(
        (t) =>
          t.sourceAccountId === source.id &&
          t.destinationAccountNumber === destination &&
          Number(t.amount) === amount &&
          new Date(t.createdAt).getTime() >= since
      );
      if (duplicate) {
        return fail(409, 'DUPLICATE_TRANSACTION',
          `An identical transfer was submitted moments ago (reference ${duplicate.reference}). Please check your transaction history before trying again.`);
      }
    }

    const available = source.balance - reservedAmount(source.id);
    if (available < amount) {
      audit('TRANSFER_REJECTED', 'Account', source.accountNumber,
        `Insufficient available balance: requested ${amount}, available ${available}`, 'FAILURE');
      return fail(422, 'INSUFFICIENT_BALANCE',
        'The available balance in this account is not sufficient for this transfer.');
    }

    const beneficiary =
      state.beneficiaries.find(
        (b) => b.customerId === user.customerId && b.accountNumber === destination && b.active
      ) || null;

    const internalDestination = state.accounts.find((a) => a.accountNumber === destination);
    const destinationName = beneficiary
      ? beneficiary.name
      : internalDestination
        ? (customerOf(internalDestination.customerId)?.fullName || `Account ${destination}`)
        : `Account ${destination}`;

    // Risk is assessed before the transaction is stored, so the transfer is not counted against
    // itself by the velocity rule.
    const customerTransfers = state.transactions.filter((t) => {
      const acc = state.accounts.find((a) => a.id === t.sourceAccountId);
      return acc && acc.customerId === user.customerId;
    });
    const failedVerifications = state.verifications.filter((v) => {
      if (v.status !== 'FAILED') return false;
      const txn = state.transactions.find((t) => t.id === v.transactionId);
      if (!txn) return false;
      const acc = state.accounts.find((a) => a.id === txn.sourceAccountId);
      return acc && acc.customerId === user.customerId;
    }).length;

    const evaluation = evaluateRisk({
      account: source,
      beneficiary,
      amount,
      recentTransfers: customerTransfers,
      failedVerifications,
      now: new Date(),
    });

    let txn;
    mutate((s) => {
      txn = {
        id: nextId('transaction'),
        reference: reference('TXN'),
        sourceAccountId: source.id,
        beneficiaryId: beneficiary ? beneficiary.id : null,
        destinationAccountNumber: destination,
        destinationName,
        amount,
        currency: source.currency,
        description: payload.description ? payload.description.trim() : null,
        status: 'PENDING',
        statusReason: null,
        riskLevel: evaluation.level,
        riskScore: evaluation.score,
        riskReason: evaluation.reason,
        idempotencyKey: payload.idempotencyKey || null,
        initiatedBy: user.username,
        createdAt: new Date().toISOString(),
        completedAt: null,
      };
      s.transactions.unshift(txn);
    });

    audit('TRANSFER_INITIATED', 'Transaction', txn.reference,
      `Transfer of ${amount} to ${destination} initiated`);
    audit('RISK_EVALUATED', 'Transaction', txn.reference,
      `Risk ${evaluation.level} score ${evaluation.score}: ${evaluation.reason}`);

    if (evaluation.level === 'LOW') {
      settleApproved(txn, 'Low risk transfer approved automatically');
    } else if (evaluation.level === 'MEDIUM') {
      mutate(() => {
        txn.status = 'PENDING_VERIFICATION';
        txn.statusReason = 'Additional verification is required before this transfer can proceed.';
      });
      raiseAlert(txn, evaluation, 'OPEN');

      const code = sixDigitCode();
      mutate((s) => {
        s.verifications.unshift({
          id: nextId('verification'),
          transactionId: txn.id,
          code,
          status: 'PENDING',
          attempts: 0,
          maxAttempts: MAX_ATTEMPTS,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + VERIFICATION_VALIDITY_MS).toISOString(),
          verifiedAt: null,
        });
      });
      audit('VERIFICATION_REQUESTED', 'Transaction', txn.reference,
        'Verification code issued, valid for 10 minutes');
      notify(source.customerId, 'VERIFICATION',
        `Verification code for transfer ${txn.reference}`,
        `Your verification code is ${code}. It is valid for 10 minutes. Enter it to release your transfer of ${txn.currency} ${amount} to ${destinationName}.`,
        txn.reference);
    } else {
      mutate(() => {
        txn.status = 'PENDING';
        txn.statusReason =
          'Held for fraud review because the transfer was classified as high risk.';
      });
      const alert = raiseAlert(txn, evaluation, 'UNDER_REVIEW');
      openCase(alert, txn, null);
      notify(source.customerId, 'FRAUD_ALERT', 'Transfer held for review',
        `Your transfer of ${txn.currency} ${amount} to ${destinationName} (reference ${txn.reference}) has been held for a security review. You will be notified once the review is complete.`,
        txn.reference);
    }

    return delay(transactionView(txn));
  },

  transactions(page = 0, size = 20) {
    const user = requireCustomer();
    const state = getState();
    const own = state.transactions.filter((t) => {
      const acc = state.accounts.find((a) => a.id === t.sourceAccountId);
      return acc && acc.customerId === user.customerId;
    });
    const start = page * size;
    const content = own.slice(start, start + size).map(transactionView);
    return delay({
      content,
      page,
      size,
      totalElements: own.length,
      totalPages: Math.max(1, Math.ceil(own.length / size)),
      last: start + size >= own.length,
    });
  },

  transaction(ref) {
    const user = requireCustomer();
    const state = getState();
    const txn = state.transactions.find((t) => t.reference === ref);
    if (!txn) return fail(404, 'NOT_FOUND', `Transaction ${ref} was not found.`);
    const acc = state.accounts.find((a) => a.id === txn.sourceAccountId);
    if (!acc || acc.customerId !== user.customerId) {
      return fail(404, 'NOT_FOUND', `Transaction ${ref} was not found.`);
    }
    return delay(transactionView(txn));
  },

  verificationStatus(ref) {
    requireCustomer();
    const state = getState();
    const txn = state.transactions.find((t) => t.reference === ref);
    if (!txn) return fail(404, 'NOT_FOUND', 'Verification request was not found.');
    const verification = state.verifications.find((v) => v.transactionId === txn.id);
    if (!verification) return fail(404, 'NOT_FOUND', 'Verification request was not found.');
    return delay({
      transactionReference: txn.reference,
      status: verification.status,
      attempts: verification.attempts,
      maxAttempts: verification.maxAttempts,
      attemptsRemaining: Math.max(0, verification.maxAttempts - verification.attempts),
      expiresAt: verification.expiresAt,
    });
  },

  submitVerification(ref, code) {
    const user = requireCustomer();
    const state = getState();
    const txn = state.transactions.find((t) => t.reference === ref);
    if (!txn) return fail(404, 'NOT_FOUND', `Transaction ${ref} was not found.`);

    const acc = state.accounts.find((a) => a.id === txn.sourceAccountId);
    if (!acc || acc.customerId !== user.customerId) {
      return fail(404, 'NOT_FOUND', `Transaction ${ref} was not found.`);
    }
    if (txn.status !== 'PENDING_VERIFICATION') {
      return fail(422, 'INVALID_STATE',
        `This transfer is not waiting for verification. Its current status is ${txn.status}.`);
    }

    const verification = state.verifications.find(
      (v) => v.transactionId === txn.id && v.status === 'PENDING'
    );
    if (!verification) {
      return fail(422, 'NO_PENDING_VERIFICATION',
        'There is no verification request waiting for this transfer.');
    }

    if (Date.now() > new Date(verification.expiresAt).getTime()) {
      mutate(() => {
        verification.status = 'EXPIRED';
      });
      settleBlocked(txn, 'The verification code expired before it was entered.');
      return fail(410, 'VERIFICATION_EXPIRED',
        'The verification code has expired and the transfer has been blocked.');
    }

    if (verification.code !== code) {
      mutate(() => {
        verification.attempts += 1;
      });

      if (verification.attempts >= verification.maxAttempts) {
        mutate(() => {
          verification.status = 'FAILED';
        });
        audit('VERIFICATION_FAILED', 'Transaction', txn.reference,
          'All verification attempts were used', 'FAILURE');
        settleBlocked(txn, `Verification failed after ${verification.maxAttempts} attempts.`);

        const alert = state.alerts.find((a) => a.transactionId === txn.id);
        if (alert && !state.cases.some((c) => c.alertId === alert.id)) {
          mutate(() => {
            alert.status = 'UNDER_REVIEW';
          });
          openCase(alert, txn, 'Opened automatically after repeated verification failure.');
        }
        return fail(422, 'VERIFICATION_FAILED',
          'The transfer has been blocked because the verification code was entered incorrectly too many times.');
      }

      audit('VERIFICATION_FAILED', 'Transaction', txn.reference,
        `Incorrect code, attempt ${verification.attempts} of ${verification.maxAttempts}`, 'FAILURE');
      const remaining = verification.maxAttempts - verification.attempts;
      return fail(422, 'INVALID_VERIFICATION_CODE',
        `That verification code is not correct. You have ${remaining} attempt(s) remaining.`);
    }

    mutate(() => {
      verification.status = 'VERIFIED';
      verification.verifiedAt = new Date().toISOString();
    });
    audit('VERIFICATION_SUCCESS', 'Transaction', txn.reference,
      'Verification completed successfully');
    settleApproved(txn, 'Released after successful additional verification.');

    const alert = getState().alerts.find((a) => a.transactionId === txn.id);
    if (alert) {
      mutate(() => {
        alert.status = 'CLOSED';
      });
    }
    return delay(transactionView(txn));
  },
};

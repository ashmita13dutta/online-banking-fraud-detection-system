import { getState, mutate } from './showcaseStore.js';
import { delay, fail, requireUser, alertView, caseView, settleApproved, settleBlocked, audit } from './core.js';

/** Fraud alert listing and fraud-case assignment/decision for the analyst screens. */
export default {
  alerts(status) {
    requireUser();
    const all = getState().alerts;
    const filtered = status ? all.filter((a) => a.status === status) : all;
    return delay(filtered.map(alertView));
  },

  alert(ref) {
    requireUser();
    const found = getState().alerts.find((a) => a.reference === ref);
    if (!found) return fail(404, 'NOT_FOUND', `Fraud alert ${ref} was not found.`);
    return delay(alertView(found));
  },

  fraudCases() {
    requireUser();
    return delay(getState().cases.map(caseView));
  },

  fraudCase(ref) {
    requireUser();
    const found = getState().cases.find((c) => c.reference === ref);
    if (!found) return fail(404, 'NOT_FOUND', `Fraud case ${ref} was not found.`);
    return delay(caseView(found));
  },

  assignCase(ref) {
    const user = requireUser();
    const state = getState();
    const fraudCase = state.cases.find((c) => c.reference === ref);
    if (!fraudCase) return fail(404, 'NOT_FOUND', `Fraud case ${ref} was not found.`);
    if (fraudCase.status.startsWith('RESOLVED')) {
      return fail(422, 'CASE_ALREADY_RESOLVED',
        `This case was already resolved as ${fraudCase.status}.`);
    }

    mutate(() => {
      fraudCase.assignedTo = user.username;
      fraudCase.status = 'UNDER_REVIEW';
      fraudCase.updatedAt = new Date().toISOString();
      const alert = state.alerts.find((a) => a.id === fraudCase.alertId);
      if (alert) alert.status = 'UNDER_REVIEW';
    });

    return delay(caseView(fraudCase));
  },

  decideCase(ref, payload) {
    const user = requireUser();
    const state = getState();
    const fraudCase = state.cases.find((c) => c.reference === ref);
    if (!fraudCase) return fail(404, 'NOT_FOUND', `Fraud case ${ref} was not found.`);
    if (fraudCase.status.startsWith('RESOLVED')) {
      return fail(422, 'CASE_ALREADY_RESOLVED',
        `This case was already resolved as ${fraudCase.status}.`);
    }

    const alert = state.alerts.find((a) => a.id === fraudCase.alertId);
    const txn = state.transactions.find((t) => t.id === alert.transactionId);

    if (txn.status === 'APPROVED' || txn.status === 'BLOCKED' || txn.status === 'FAILED') {
      return fail(422, 'INVALID_STATE',
        `This transfer is already ${txn.status} and can no longer be changed.`);
    }

    const approve = String(payload.decision).toUpperCase() === 'APPROVE';
    if (approve) {
      settleApproved(txn, `Released by fraud review: ${payload.remarks}`);
    } else {
      settleBlocked(txn, `Blocked by fraud review: ${payload.remarks}`);
    }

    mutate(() => {
      fraudCase.status = approve ? 'RESOLVED_APPROVED' : 'RESOLVED_BLOCKED';
      fraudCase.remarks = payload.remarks;
      fraudCase.decidedBy = user.username;
      fraudCase.assignedTo = fraudCase.assignedTo || user.username;
      fraudCase.closedAt = new Date().toISOString();
      fraudCase.updatedAt = new Date().toISOString();
      alert.status = 'CLOSED';
    });

    audit('FRAUD_CASE_DECIDED', 'FraudCase', fraudCase.reference,
      `Decision ${String(payload.decision).toUpperCase()} on transaction ${txn.reference}: ${payload.remarks}`);

    return delay(caseView(fraudCase));
  },
};

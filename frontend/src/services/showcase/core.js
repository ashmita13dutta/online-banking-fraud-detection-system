import { getState, mutate, nextId } from './showcaseStore.js';

/**
 * Shared infrastructure used by every showcase domain module: request-shaped errors, session
 * handling, audit/notification writers, view projections (API-shaped objects built from internal
 * state), and the transaction-settlement primitives that both the transfer flow and fraud-case
 * decisions rely on.
 *
 * Split out of the original single-file showcase service so each domain (auth, accounts,
 * transactions, disputes, fraud monitoring, admin, reports) can live in its own module without
 * duplicating this plumbing. Behaviour is unchanged — this is the same code, just relocated.
 */

const SESSION_KEY = 'obfds.showcase.session';
const LATENCY_MS = 140;

// ---------------------------------------------------------------- infrastructure --

export function delay(value) {
  return new Promise((resolve) => setTimeout(() => resolve({ data: value }), LATENCY_MS));
}

/** Builds an axios-shaped error so screens can read it exactly as they read a real API failure. */
function apiError(status, code, message, fieldErrors = {}) {
  const error = new Error(message);
  error.response = {
    status,
    data: {
      timestamp: new Date().toISOString(),
      status,
      code,
      message,
      path: '(showcase mode)',
      fieldErrors,
    },
  };
  return error;
}

/** Used inside a method body to return a failure. */
export function fail(status, code, message, fieldErrors = {}) {
  return Promise.reject(apiError(status, code, message, fieldErrors));
}

function setSession(username) {
  try {
    window.localStorage.setItem(SESSION_KEY, username);
  } catch {
    // Storage unavailable: the session simply will not survive a refresh.
  }
}

/** Clears the showcase session. Used by login/register on success and by the demo reset control. */
export function clearSession() {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing to clear.
  }
}

function currentUsername() {
  try {
    return window.localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function currentUser() {
  const username = currentUsername();
  if (!username) return null;
  return getState().users.find((user) => user.username === username) || null;
}

export { setSession };

/**
 * Guards throw a plain Error rather than a rejected promise. The exported service wraps every
 * method so that a throw becomes a rejection, which keeps callers on the single `.catch()` path
 * they use against the real API.
 */
export function requireUser() {
  const user = currentUser();
  if (!user) {
    throw apiError(401, 'UNAUTHENTICATED', 'Authentication is required to access this resource.');
  }
  return user;
}

export function requireCustomer() {
  const user = requireUser();
  if (!user.customerId) {
    throw apiError(403, 'NOT_A_CUSTOMER', 'This operation is only available to bank customers.');
  }
  return user;
}

export function audit(action, entityType, entityReference, details, outcome = 'SUCCESS', asUser = null) {
  const user = asUser || currentUser();
  mutate((state) => {
    state.auditLog.unshift({
      id: nextId('audit'),
      occurredAt: new Date().toISOString(),
      username: user ? user.username : 'anonymous',
      roles: user ? user.roles.map((role) => `ROLE_${role}`).join(',') : null,
      action,
      entityType,
      entityReference,
      details,
      outcome,
    });
  });
}

export function notify(customerId, type, title, message, relatedReference) {
  mutate((state) => {
    state.notifications.unshift({
      id: nextId('notification'),
      customerId,
      type,
      title,
      message,
      relatedReference,
      read: false,
      createdAt: new Date().toISOString(),
    });
  });
}

// -------------------------------------------------------------------- projections --

export function reservedAmount(accountId) {
  return getState()
    .transactions.filter(
      (txn) =>
        txn.sourceAccountId === accountId &&
        (txn.status === 'PENDING' || txn.status === 'PENDING_VERIFICATION')
    )
    .reduce((total, txn) => total + Number(txn.amount), 0);
}

export function accountView(account) {
  const reserved = reservedAmount(account.id);
  return {
    id: account.id,
    accountNumber: account.accountNumber,
    accountType: account.accountType,
    balance: account.balance,
    availableBalance: account.balance - reserved,
    currency: account.currency,
    status: account.status,
    openedAt: account.openedAt,
  };
}

function hasOpenVerification(txn) {
  return (
    txn.status === 'PENDING_VERIFICATION' &&
    getState().verifications.some(
      (v) => v.transactionId === txn.id && v.status === 'PENDING'
    )
  );
}

export function transactionView(txn) {
  const state = getState();
  const source = state.accounts.find((a) => a.id === txn.sourceAccountId);
  return {
    id: txn.id,
    reference: txn.reference,
    sourceAccountNumber: source ? source.accountNumber : '',
    destinationAccountNumber: txn.destinationAccountNumber,
    destinationName: txn.destinationName,
    amount: txn.amount,
    currency: txn.currency,
    description: txn.description,
    status: txn.status,
    statusReason: txn.statusReason,
    riskLevel: txn.riskLevel,
    riskScore: txn.riskScore,
    riskReason: txn.riskReason,
    verificationRequired: hasOpenVerification(txn),
    initiatedBy: txn.initiatedBy,
    createdAt: txn.createdAt,
    completedAt: txn.completedAt,
  };
}

export function customerOf(customerId) {
  return getState().users.find((user) => user.customerId === customerId) || null;
}

export function alertView(alert) {
  const state = getState();
  const txn = state.transactions.find((t) => t.id === alert.transactionId);
  const source = state.accounts.find((a) => a.id === txn.sourceAccountId);
  const owner = customerOf(source.customerId);
  const fraudCase = state.cases.find((c) => c.alertId === alert.id);
  return {
    id: alert.id,
    reference: alert.reference,
    transactionReference: txn.reference,
    customerName: owner ? owner.fullName : 'Unknown',
    customerNumber: owner ? owner.customerNumber : '',
    sourceAccountNumber: source.accountNumber,
    destinationAccountNumber: txn.destinationAccountNumber,
    amount: txn.amount,
    riskLevel: alert.riskLevel,
    riskScore: alert.riskScore,
    reason: alert.reason,
    status: alert.status,
    transactionStatus: txn.status,
    caseReference: fraudCase ? fraudCase.reference : null,
    createdAt: alert.createdAt,
  };
}

export function caseView(fraudCase) {
  const state = getState();
  const alert = state.alerts.find((a) => a.id === fraudCase.alertId);
  const txn = state.transactions.find((t) => t.id === alert.transactionId);
  const source = state.accounts.find((a) => a.id === txn.sourceAccountId);
  const owner = customerOf(source.customerId);
  return {
    id: fraudCase.id,
    reference: fraudCase.reference,
    alertReference: alert.reference,
    transactionReference: txn.reference,
    customerName: owner ? owner.fullName : 'Unknown',
    amount: txn.amount,
    riskLevel: alert.riskLevel,
    riskScore: alert.riskScore,
    riskReason: txn.riskReason,
    transactionStatus: txn.status,
    status: fraudCase.status,
    assignedTo: fraudCase.assignedTo,
    remarks: fraudCase.remarks,
    decidedBy: fraudCase.decidedBy,
    createdAt: fraudCase.createdAt,
    updatedAt: fraudCase.updatedAt,
    closedAt: fraudCase.closedAt,
  };
}

export function disputeView(dispute) {
  const state = getState();
  const txn = state.transactions.find((t) => t.id === dispute.transactionId);
  const owner = customerOf(dispute.customerId);
  return {
    id: dispute.id,
    reference: dispute.reference,
    transactionReference: txn ? txn.reference : '',
    transactionAmount: txn ? txn.amount : 0,
    customerName: owner ? owner.fullName : 'Unknown',
    subject: dispute.subject,
    description: dispute.description,
    status: dispute.status,
    resolution: dispute.resolution,
    handledBy: dispute.handledBy,
    createdAt: dispute.createdAt,
    updatedAt: dispute.updatedAt,
  };
}

export function userView(user) {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    email: user.email,
    roles: [...user.roles].sort(),
    enabled: user.enabled,
    customerNumber: user.customerNumber || null,
    createdAt: user.createdAt,
  };
}

// ------------------------------------------------------------ transaction settling --

export function settleApproved(txn, reason) {
  mutate((state) => {
    const source = state.accounts.find((a) => a.id === txn.sourceAccountId);

    // Defensive re-check: a held transfer may have been overtaken while it waited.
    if (source.balance < Number(txn.amount)) {
      txn.status = 'FAILED';
      txn.statusReason = 'Balance was no longer sufficient when the transfer was released.';
      txn.completedAt = new Date().toISOString();
      return;
    }

    source.balance -= Number(txn.amount);

    const destination = state.accounts.find(
      (a) => a.accountNumber === txn.destinationAccountNumber && a.id !== source.id
    );
    if (destination) {
      destination.balance += Number(txn.amount);
    }

    txn.status = 'APPROVED';
    txn.statusReason = reason;
    txn.completedAt = new Date().toISOString();
  });

  if (txn.status === 'APPROVED') {
    audit('TRANSACTION_APPROVED', 'Transaction', txn.reference,
      `Transfer of ${txn.amount} approved: ${reason}`);
    const source = getState().accounts.find((a) => a.id === txn.sourceAccountId);
    notify(source.customerId, 'TRANSACTION', 'Transfer completed',
      `Your transfer of ${txn.currency} ${txn.amount} to ${txn.destinationName} has been completed. Reference ${txn.reference}.`,
      txn.reference);
  } else {
    const source = getState().accounts.find((a) => a.id === txn.sourceAccountId);
    audit('TRANSFER_REJECTED', 'Transaction', txn.reference, txn.statusReason, 'FAILURE');
    notify(source.customerId, 'TRANSACTION', 'Transfer failed',
      `Transfer ${txn.reference} could not be completed because the account balance was no longer sufficient.`,
      txn.reference);
  }
}

export function settleBlocked(txn, reason) {
  mutate(() => {
    txn.status = 'BLOCKED';
    txn.statusReason = reason;
    txn.completedAt = new Date().toISOString();
  });
  audit('TRANSACTION_BLOCKED', 'Transaction', txn.reference, reason);
  const source = getState().accounts.find((a) => a.id === txn.sourceAccountId);
  notify(source.customerId, 'SECURITY', 'Transfer blocked',
    `Your transfer of ${txn.currency} ${txn.amount} to ${txn.destinationName} (reference ${txn.reference}) has been blocked. ${reason}`,
    txn.reference);
}

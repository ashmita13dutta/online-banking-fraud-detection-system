import { getState, mutate, nextId, reference } from './showcaseStore.js';
import { delay, fail, requireCustomer, requireUser, disputeView, audit, notify } from './core.js';

/** Customer complaint/dispute submission and the operations resolution queue. */
export default {
  submitDispute(payload) {
    const user = requireCustomer();
    const state = getState();
    const txn = state.transactions.find(
      (t) => t.reference === (payload.transactionReference || '').trim()
    );
    if (!txn) return fail(404, 'NOT_FOUND', 'Transaction was not found.');

    const acc = state.accounts.find((a) => a.id === txn.sourceAccountId);
    if (!acc || acc.customerId !== user.customerId) {
      return fail(404, 'NOT_FOUND', 'Transaction was not found.');
    }
    if (state.disputes.some(
      (d) => d.transactionId === txn.id && (d.status === 'OPEN' || d.status === 'UNDER_REVIEW')
    )) {
      return fail(409, 'DISPUTE_ALREADY_OPEN',
        'There is already an open dispute for this transaction.');
    }

    let created;
    mutate((s) => {
      created = {
        id: nextId('dispute'),
        reference: reference('DSP'),
        customerId: user.customerId,
        transactionId: txn.id,
        subject: payload.subject.trim(),
        description: payload.description.trim(),
        status: 'OPEN',
        resolution: null,
        handledBy: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      s.disputes.unshift(created);
    });

    audit('DISPUTE_SUBMITTED', 'Dispute', created.reference,
      `Dispute raised against transaction ${txn.reference}`);
    notify(user.customerId, 'DISPUTE', 'Complaint received',
      `We have received your complaint ${created.reference} about transaction ${txn.reference}. Our team will review it and update you.`,
      created.reference);

    return delay(disputeView(created));
  },

  myDisputes() {
    const user = requireCustomer();
    return delay(
      getState().disputes.filter((d) => d.customerId === user.customerId).map(disputeView)
    );
  },

  disputeQueue() {
    requireUser();
    return delay(getState().disputes.map(disputeView));
  },

  resolveDispute(ref, payload) {
    const user = requireUser();
    const dispute = getState().disputes.find((d) => d.reference === ref);
    if (!dispute) return fail(404, 'NOT_FOUND', `Dispute ${ref} was not found.`);
    if (dispute.status === 'RESOLVED' || dispute.status === 'REJECTED') {
      return fail(422, 'DISPUTE_ALREADY_CLOSED',
        `This dispute was already closed as ${dispute.status}.`);
    }

    mutate(() => {
      dispute.status = payload.status;
      dispute.resolution = payload.resolution.trim();
      dispute.handledBy = user.username;
      dispute.updatedAt = new Date().toISOString();
    });

    audit('DISPUTE_RESOLVED', 'Dispute', dispute.reference,
      `Dispute set to ${payload.status}: ${payload.resolution}`);
    notify(dispute.customerId, 'DISPUTE', `Update on complaint ${dispute.reference}`,
      `Your complaint ${dispute.reference} is now ${payload.status}. ${payload.resolution}`,
      dispute.reference);

    return delay(disputeView(dispute));
  },
};

import { getState, mutate, nextId } from './showcaseStore.js';
import { delay, fail, requireCustomer, reservedAmount, accountView, audit } from './core.js';

/** Account balances and beneficiary (saved payee) management for the showcase service. */
export default {
  accounts() {
    const user = requireCustomer();
    return delay(
      getState()
        .accounts.filter((a) => a.customerId === user.customerId)
        .map(accountView)
    );
  },

  balance(accountNumber) {
    const user = requireCustomer();
    const account = getState().accounts.find(
      (a) => a.accountNumber === accountNumber && a.customerId === user.customerId
    );
    if (!account) {
      return fail(404, 'NOT_FOUND', `Account ${accountNumber} was not found.`);
    }
    const reserved = reservedAmount(account.id);
    return delay({
      accountNumber: account.accountNumber,
      balance: account.balance,
      availableBalance: account.balance - reserved,
      reservedAmount: reserved,
      currency: account.currency,
      asOf: new Date().toISOString(),
    });
  },

  beneficiaries() {
    const user = requireCustomer();
    return delay(
      getState()
        .beneficiaries.filter((b) => b.customerId === user.customerId && b.active)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    );
  },

  addBeneficiary(payload) {
    const user = requireCustomer();
    const state = getState();
    const accountNumber = (payload.accountNumber || '').trim();

    if (state.accounts.some((a) => a.accountNumber === accountNumber && a.customerId === user.customerId)) {
      return fail(422, 'OWN_ACCOUNT_AS_BENEFICIARY',
        'You cannot add one of your own accounts as a beneficiary.');
    }
    if (state.beneficiaries.some((b) => b.customerId === user.customerId && b.accountNumber === accountNumber)) {
      return fail(409, 'BENEFICIARY_EXISTS',
        'This account number is already saved in your beneficiary list.');
    }

    let created;
    mutate((s) => {
      created = {
        id: nextId('beneficiary'),
        customerId: user.customerId,
        name: payload.name.trim(),
        accountNumber,
        bankName: payload.bankName.trim(),
        ifscCode: payload.ifscCode ? payload.ifscCode.trim() : null,
        nickname: payload.nickname ? payload.nickname.trim() : null,
        active: true,
        createdAt: new Date().toISOString(),
      };
      s.beneficiaries.push(created);
    });

    audit('BENEFICIARY_ADDED', 'Beneficiary', created.accountNumber,
      `Beneficiary ${created.name} added by customer ${user.customerNumber}`);
    return delay(created);
  },

  removeBeneficiary(id) {
    const user = requireCustomer();
    const beneficiary = getState().beneficiaries.find(
      (b) => b.id === id && b.customerId === user.customerId
    );
    if (!beneficiary) {
      return fail(404, 'NOT_FOUND', 'Beneficiary was not found.');
    }
    mutate(() => {
      beneficiary.active = false;
    });
    audit('BENEFICIARY_REMOVED', 'Beneficiary', beneficiary.accountNumber,
      `Beneficiary ${beneficiary.name} deactivated`);
    return delay({ message: 'Beneficiary removed from your list.' });
  },
};

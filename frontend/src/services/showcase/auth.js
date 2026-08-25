import { getState, mutate, nextId } from './showcaseStore.js';
import { delay, fail, setSession, currentUser, audit } from './core.js';

/** Registration, login and current-profile lookup for the showcase (in-browser) service. */
export default {
  register(payload) {
    const state = getState();
    const username = (payload.username || '').trim();
    const email = (payload.email || '').trim().toLowerCase();

    if (state.users.some((u) => u.username === username)) {
      return fail(409, 'USERNAME_TAKEN', 'That username is already registered.');
    }
    if (state.users.some((u) => u.email === email)) {
      return fail(409, 'EMAIL_TAKEN', 'That email address is already registered.');
    }

    let created;
    mutate((s) => {
      const customerId = nextId('customer');
      created = {
        id: nextId('user'),
        username,
        password: payload.password,
        fullName: payload.fullName.trim(),
        email,
        roles: ['CUSTOMER'],
        enabled: true,
        customerId,
        customerNumber: `CUST${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        phone: payload.phone || null,
        address: payload.address || null,
        createdAt: new Date().toISOString(),
      };
      s.users.push(created);
      s.accounts.push({
        id: nextId('account'),
        accountNumber: `9${String(Math.floor(10000000000 + Math.random() * 89999999999))}`,
        customerId,
        accountType: 'SAVINGS',
        balance: 25000.0,
        currency: 'INR',
        status: 'ACTIVE',
        openedAt: new Date().toISOString(),
      });
    });

    setSession(created.username);
    audit('REGISTER', 'Customer', created.customerNumber, 'New customer registered', 'SUCCESS', created);

    return delay({
      token: `showcase.${created.username}`,
      expiresInSeconds: 7200,
      username: created.username,
      fullName: created.fullName,
      roles: created.roles,
      customerNumber: created.customerNumber,
    });
  },

  login(payload) {
    const username = (payload.username || '').trim();
    const user = getState().users.find((u) => u.username === username);

    if (!user || user.password !== payload.password) {
      audit('LOGIN_FAILURE', 'ApplicationUser', username, 'Login rejected', 'FAILURE',
        user || { username, roles: [] });
      return fail(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');
    }
    if (!user.enabled) {
      return fail(403, 'ACCOUNT_DISABLED',
        'This login has been disabled. Please contact the bank administrator.');
    }

    setSession(user.username);
    audit('LOGIN_SUCCESS', 'ApplicationUser', user.username, 'Login successful', 'SUCCESS', user);

    return delay({
      token: `showcase.${user.username}`,
      expiresInSeconds: 7200,
      username: user.username,
      fullName: user.fullName,
      roles: user.roles,
      customerNumber: user.customerNumber || null,
    });
  },

  profile() {
    const user = currentUser();
    if (!user) {
      return fail(401, 'UNAUTHENTICATED', 'Authentication is required to access this resource.');
    }
    return delay({
      username: user.username,
      fullName: user.fullName,
      email: user.email,
      roles: user.roles,
      customerNumber: user.customerNumber || null,
      phone: user.phone || null,
      address: user.address || null,
    });
  },
};

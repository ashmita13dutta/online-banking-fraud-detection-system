import { getState, mutate } from './showcaseStore.js';
import { delay, fail, requireUser, userView, audit } from './core.js';

/** User and role administration for the showcase service (bank-admin screens). */
export default {
  users() {
    requireUser();
    return delay(getState().users.map(userView));
  },

  roles() {
    requireUser();
    return delay(['BANK_ADMIN', 'CUSTOMER', 'FRAUD_ANALYST', 'OPS_OFFICER', 'SYSTEM_ADMIN']);
  },

  updateUserRoles(userId, roles) {
    const actor = requireUser();
    const target = getState().users.find((u) => u.id === userId);
    if (!target) return fail(404, 'NOT_FOUND', 'User was not found.');
    if (!roles || roles.length === 0) {
      return fail(400, 'VALIDATION_FAILED', 'A user must keep at least one role.', {
        roles: 'A user must keep at least one role',
      });
    }
    if (target.username === actor.username && !roles.includes('BANK_ADMIN')) {
      return fail(422, 'CANNOT_REMOVE_OWN_ADMIN_ROLE',
        'You cannot remove the administrator role from your own account.');
    }

    const previous = [...target.roles].sort();
    mutate(() => {
      target.roles = [...roles];
    });
    audit('USER_ROLES_UPDATED', 'ApplicationUser', target.username,
      `Roles changed from [${previous.join(', ')}] to [${[...roles].sort().join(', ')}]`);
    return delay(userView(target));
  },

  updateUserStatus(userId, enabled) {
    const actor = requireUser();
    const target = getState().users.find((u) => u.id === userId);
    if (!target) return fail(404, 'NOT_FOUND', 'User was not found.');
    if (target.username === actor.username && !enabled) {
      return fail(422, 'CANNOT_DISABLE_SELF', 'You cannot disable your own login.');
    }
    mutate(() => {
      target.enabled = enabled;
    });
    audit('USER_STATUS_UPDATED', 'ApplicationUser', target.username,
      `Login ${enabled ? 'enabled' : 'disabled'}`);
    return delay(userView(target));
  },
};

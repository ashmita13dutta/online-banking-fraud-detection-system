import { getState, mutate } from './showcaseStore.js';
import { delay, fail, requireCustomer } from './core.js';

/** In-app notification listing and read-state for the showcase service. */
export default {
  notifications() {
    const user = requireCustomer();
    return delay(getState().notifications.filter((n) => n.customerId === user.customerId));
  },

  unreadCount() {
    const user = requireCustomer();
    return delay({
      unread: getState().notifications.filter((n) => n.customerId === user.customerId && !n.read)
        .length,
    });
  },

  markNotificationRead(id) {
    const user = requireCustomer();
    const notification = getState().notifications.find(
      (n) => n.id === id && n.customerId === user.customerId
    );
    if (!notification) return fail(404, 'NOT_FOUND', 'Notification was not found.');
    mutate(() => {
      notification.read = true;
    });
    return delay(notification);
  },

  markAllNotificationsRead() {
    const user = requireCustomer();
    let count = 0;
    mutate((state) => {
      state.notifications
        .filter((n) => n.customerId === user.customerId && !n.read)
        .forEach((n) => {
          n.read = true;
          count += 1;
        });
    });
    return delay({ message: `${count} notification(s) marked as read.` });
  },
};

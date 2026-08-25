import { resetShowcase } from './showcaseStore.js';
import { clearSession } from './core.js';
import auth from './auth.js';
import accounts from './accounts.js';
import transactions from './transactions.js';
import notifications from './notifications.js';
import disputes from './disputes.js';
import fraud from './fraud.js';
import admin from './admin.js';
import reports from './reports.js';

/**
 * A complete in-browser implementation of the banking API, used by the public showcase build.
 *
 * It reproduces the behaviour of the Spring Boot backend closely enough that the interface can be
 * explored properly: the same validation rules, the same fraud scoring, the same transaction
 * states, the same notification and audit behaviour.
 *
 * What it is not: it is not a backend. Nothing leaves the browser, no real account exists, and no
 * money of any kind is involved.
 *
 * Every method returns a promise resolving to `{ data }` and rejects with an axios-shaped error,
 * so the screens cannot tell which implementation they are talking to.
 *
 * The implementation itself is split by domain (auth, accounts, transactions, notifications,
 * disputes, fraud, admin, reports) with shared plumbing in `core.js`; this file just assembles the
 * pieces into the single object every screen imports through `../bankingService.js`.
 */
const service = {
  ...auth,
  ...accounts,
  ...transactions,
  ...notifications,
  ...disputes,
  ...fraud,
  ...admin,
  ...reports,

  /** Clears the simulated data and signs the visitor out. Showcase mode only. */
  resetShowcaseData() {
    resetShowcase();
    clearSession();
  },
};

/**
 * Every method is wrapped so that a guard throwing synchronously still reaches the caller as a
 * rejected promise. Without this a screen calling `service.x().catch(...)` would see the error
 * escape the promise chain entirely.
 */
const showcaseBankingService = Object.fromEntries(
  Object.entries(service).map(([name, fn]) => [
    name,
    (...args) => {
      try {
        return fn.apply(service, args);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  ])
);

export default showcaseBankingService;

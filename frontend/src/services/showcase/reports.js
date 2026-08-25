import { getState } from './showcaseStore.js';
import { delay, requireUser, audit as writeAudit } from './core.js';

/**
 * Audit-trail search and the operational/fraud report endpoints.
 *
 * Note the import alias: this module's own public API method is also named `audit` (matching the
 * real backend's `/api/audit` endpoint), so the shared audit-log writer from `core.js` is imported
 * as `writeAudit` to avoid shadowing it.
 */
export default {
  audit(params = {}) {
    requireUser();
    const { username, action, page = 0, size = 25 } = params;
    let entries = getState().auditLog;
    if (username) {
      entries = entries.filter((e) => e.username === username);
    }
    if (action) {
      entries = entries.filter((e) => e.action === action);
    }
    const start = page * size;
    return delay({
      content: entries.slice(start, start + size),
      page,
      size,
      totalElements: entries.length,
      totalPages: Math.max(1, Math.ceil(entries.length / size)),
      last: start + size >= entries.length,
    });
  },

  operationalReport() {
    requireUser();
    const state = getState();
    const byStatus = (status) => state.transactions.filter((t) => t.status === status).length;
    const report = {
      generatedAt: new Date().toISOString(),
      totalCustomers: state.users.filter((u) => u.customerId).length,
      totalAccounts: state.accounts.length,
      totalTransactions: state.transactions.length,
      approvedTransactions: byStatus('APPROVED'),
      pendingTransactions: byStatus('PENDING'),
      pendingVerificationTransactions: byStatus('PENDING_VERIFICATION'),
      blockedTransactions: byStatus('BLOCKED'),
      failedTransactions: byStatus('FAILED'),
      totalApprovedAmount: state.transactions
        .filter((t) => t.status === 'APPROVED')
        .reduce((sum, t) => sum + Number(t.amount), 0),
      openDisputes: state.disputes.filter((d) => d.status === 'OPEN').length,
    };
    writeAudit('REPORT_GENERATED', 'Report', 'OPERATIONAL', 'OPERATIONAL report generated');
    return delay(report);
  },

  fraudReport() {
    requireUser();
    const state = getState();
    const byRisk = (level) => state.transactions.filter((t) => t.riskLevel === level).length;
    const total = state.transactions.length;
    const report = {
      generatedAt: new Date().toISOString(),
      lowRiskTransactions: byRisk('LOW'),
      mediumRiskTransactions: byRisk('MEDIUM'),
      highRiskTransactions: byRisk('HIGH'),
      totalAlerts: state.alerts.length,
      openAlerts: state.alerts.filter((a) => a.status === 'OPEN').length,
      closedAlerts: state.alerts.filter((a) => a.status === 'CLOSED').length,
      totalCases: state.cases.length,
      openCases: state.cases.filter((c) => !c.status.startsWith('RESOLVED')).length,
      casesApproved: state.cases.filter((c) => c.status === 'RESOLVED_APPROVED').length,
      casesBlocked: state.cases.filter((c) => c.status === 'RESOLVED_BLOCKED').length,
      detectionRatePercent: total === 0 ? 0 : Math.round((state.alerts.length / total) * 10000) / 100,
    };
    writeAudit('REPORT_GENERATED', 'Report', 'FRAUD', 'FRAUD report generated');
    return delay(report);
  },
};

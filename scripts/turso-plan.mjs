export const isTursoFreePlan = plan => ["free", "starter"].includes(String(plan || "").toLowerCase());

export function tursoUsageAllowsPreflight(report) {
  return report?.scope === "organization" && report.organizationBudgetEnforced === true &&
    report.subscription?.freePlanConfirmed === true && isTursoFreePlan(report.subscription?.plan) &&
    report.subscription?.overages === false && report.metrics?.length === 4 &&
    report.metrics.every(metric => Number(metric.projectedPercent ?? metric.percent) < Number(report.maxPercent || 75));
}

// Where a spec saves its review pictures. Tests write to test-results/report-shots/<name>
// so a normal run never overwrites the committed report in docs/reports/<name>.
// REPORT_SHOTS=1 writes into docs/reports on purpose (refreshing a report).
import { join } from "node:path";

export const reportDir = (name) => process.env.REPORT_SHOTS === "1"
  ? join(process.cwd(), "docs", "reports", name)
  : join(process.cwd(), "test-results", "report-shots", name);

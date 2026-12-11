import { clearRunSecrets, readRunSecrets } from "./runSecrets";
import { databaseUrlSecrets, scanDirectories, type Secret } from "./scanArtifacts";

/**
 * QM-142: run after Playwright (`npm run e2e`, and its own CI step before the upload). Exits 1 if
 * any artifact holds a password, token or database detail; prints only file names and labels.
 * The directories are the ones playwright.config.ts writes.
 */
const secrets: Secret[] = [
  { label: "the demo password", value: process.env.E2E_DEMO_PASSWORD ?? "" },
  ...databaseUrlSecrets(process.env.E2E_DEV_DATABASE_URL),
  ...readRunSecrets(),
];
if (!secrets[0]!.value) {
  console.error("scan-artifacts: E2E_DEMO_PASSWORD is not set, so the scan can't check for it.");
  process.exit(1);
}
const findings = scanDirectories(["playwright-report", "test-results"], secrets);
clearRunSecrets();
if (findings.length > 0) {
  // QM-181: where (a JSON path and byte offset), so the next finding can be traced without the value.
  for (const { file, label, where } of findings) console.error(`scan-artifacts: ${file} holds ${label}${where ? ` at ${where}` : ""}`);
  console.error("scan-artifacts: FAILED. Don't upload or share these artifacts; delete them.");
  process.exit(1);
}
console.log(`scan-artifacts: no secret found in playwright-report/ or test-results/ (${secrets.length} secrets and the token patterns checked).`);

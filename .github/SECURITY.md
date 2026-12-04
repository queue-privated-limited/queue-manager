# Security Policy

## Reporting a Vulnerability

**Please do NOT report security vulnerabilities through public GitHub Issues or pull requests.**

If you discover a security vulnerability in Queue Manager (`QM`), please report it privately:

1. **GitHub Private Vulnerability Reporting (Preferred)**:
   - Navigate to the **Security** tab of `queue-privated-limited/queue-manager` → **Advisories** → **Report a vulnerability**.
2. **Email Fallback**:
   - Email `luckyshubham16@gmail.com` with subject `[SECURITY][QM] <brief summary>`.

## What to Include

- Affected component/endpoint/role (`USER`, `OPERATOR`, `SERVICE_PROVIDER`)
- Step-by-step reproduction instructions or proof-of-concept
- Potential impact (e.g., RBAC bypass, IDOR, PII exposure, SMS-pumping)

## Response & Disclosure Timeline

- **Acknowledgment**: Within **48 hours**
- **Triage & Severity Assessment**: Within **5 business days**
- **Remediation**: Critical/High issues are patched in a private advisory fork and released prior to public disclosure.

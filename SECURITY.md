# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them
privately through GitHub: the repository's **Security** tab →
**Report a vulnerability**. Include steps to reproduce and the impact you
expect.

We aim to acknowledge reports within 3 working days and to agree a fix and
disclosure date with you. Please give us reasonable time to fix the issue
before disclosing it.

## Scope

In scope: this repository's code, including access rules (the app's
permission checks and Postgres row-level security), authentication and
session handling, and file access.

Out of scope: hosted instances run by third parties, denial-of-service by
volume, and findings that need a compromised account or device.

## Never share secrets

Don't include real credentials, database URLs, personal data or production
details in issues, pull requests or reports.

# Contributing to NEXUS

NEXUS is a governance workspace for authorized security assessments. Contributions that improve permission enforcement, evidence integrity, reproducibility, usability and documentation are welcome.

## Development workflow

1. Fork the repository and create a branch from `main`.
2. Install Node.js 22 and pnpm matching the `packageManager` field in `package.json`.
3. Run `pnpm install --frozen-lockfile`. See the [setup instructions](README.md#-getting-started) and [.env.example](.env.example) for service configuration.
4. Make a focused change. Add regression tests for behavior changes, particularly permission decisions.
5. Run the same checks as CI:

   ```sh
   pnpm check
   pnpm test
   pnpm build
   ```

6. Open a pull request explaining the problem, changes, tests actually run, and any limitations. Include reproduction steps or synthetic test data when relevant.

## Project boundaries

Use only local fixtures or systems you have explicit permission to test. Do not include real customer evidence, credentials, session tokens, private logs, or third-party data in issues, tests, commits, or screenshots. Development logs are local artifacts.

Changes to authorization, approval state, storage access, and audit attribution should include tests for allowed and denied paths. Keep [the security review](docs/security-review/) aligned with verified behavior.

For suspected vulnerabilities, follow the [security policy](SECURITY.md).

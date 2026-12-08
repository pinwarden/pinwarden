# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities privately rather than opening a public issue.

Until a dedicated security contact is published, use GitHub's private vulnerability reporting ("Report a vulnerability" under the Security tab) if enabled on the repository.

Please include:

- A clear description of the issue and affected files or commands
- Steps to reproduce with minimal, inert examples
- Any suggested fix, if you have one

Pinwarden is currently maintained as a small open-source project. We aim to acknowledge private reports within a few days and provide status updates as fixes are prepared, without fixed SLA guarantees.

## Scope

In scope:

- Accidental execution of discovered skills, scripts, or MCP servers during read-only operations
- Secret or environment variable *values* leaking into terminal output, JSON, logs, or lockfiles
- Terminal escape injection or unescaped HTML output from untrusted skill/MCP text
- Path traversal or destructive file operations in quarantine/restore

## Test Fixtures

All files under `fixtures/` (including `fixtures/demo/`) are inert test data using `example.invalid` hosts and placeholder environment variable names. Do not install demo fixture skills into a live agent harness.

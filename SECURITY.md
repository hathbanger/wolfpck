# Security

Wolfpack runs agents that execute commands, edit files and use your accounts, so security reports matter. Please report a vulnerability privately rather than in a public issue.

## Report a vulnerability

Use **Report a vulnerability** on the repository's [Security tab](https://github.com/hathbanger/wolfpck/security/advisories/new). Include the version (`wolfpack status` prints it), what an attacker can do, and the steps to reproduce it. You'll get an acknowledgement within a few days and a fix or a plan once the report is confirmed.

## In scope

- Anything that lets an agent, a guest or a remote client exceed its grants: tool access, Pack boundaries, the command sandbox, homebase file access, device roles or lockdown.
- Authentication and pairing: passkeys, device tokens, pairing codes, the control credential.
- Secrets: the Secure Vault, agent credential grants, and anything written to logs, receipts or exports that shouldn't be.
- The installer and update path: `wolfpck.app/install`, release checksums, and the app bundle.
- Extensions escaping the permissions shown at install, and tampering with an installed extension's pinned SHA-256.

## Out of scope

- An extension you chose to install doing what its permissions allow. Extensions run in-process with the server, like editor plugins: install only ones you trust.
- A model provider's behavior, or prompt injection that stays inside an agent's existing grants. Reports that show injection crossing a grant boundary are in scope.
- Ad-hoc signed builds triggering Gatekeeper warnings. That's expected until releases are notarized.

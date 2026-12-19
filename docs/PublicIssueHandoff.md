# Scope a private Alpha handoff to a public issue

To authorize sharing only a public GitHub issue from an existing Alpha assignment question, answer the original card with:

```text
/delegate-public-issue https://github.com/owner/repo/issues/123 EngineeringAgent IndependentQA
```

The QA recipient is optional. Use unambiguous active Pack member names without spaces or stable membership IDs. The issue must already be in the original direct owner request and match the Pack's configured repository. Wolfpack checks that the issue is open and anonymously readable before resolving the card. Do not include issue contents, notes, tokens, paths, or any other parameters. If verification fails, the original question stays pending.

This owner action does not enable consultation on the private task. The assignments retain the original goal and Alpha while giving each worker just the verified issue URL and fixed role criteria. Existing work delivery and receiving receipts apply. A resubmission returns the original worker IDs; it never creates another assignment. Hiding the consent, cancelling or revising the source task, or revoking a required member grant prevents further use of the authorization.

## An issue readable through this Pack's GitHub connection

In the original assignment card, this exact form works for an open issue in the verified Pack workspace, including a non-public issue readable through the Pack connection:

```text
Continue https://github.com/owner/repo/issues/123. Assign EngineeringAgent to engineering and IndependentQA to independent QA. Share only the issue and disposable fixtures.
```

The host checks the Pack's approved mounted source and its Git `origin`, resolves both active recipients, checks each recipient's grants, and reads the exact issue through its normal GitHub connection. Workers receive only the issue URL and fixed role instructions. The same Pack connection allows both workers to inspect the exact issue and repository. Engineering can open and update its own issue-linked draft PR using the managed runner. Independent QA can inspect or check the same linked draft. Other issue writes, direct workspace access and additional handoffs remain outside this scope. Existing member grants and the verified mount are checked on each use.

To recover without asking for consent again, submit `/resume-scoped-issue` on the **original** card through the authenticated owner command. This reuses the recorded owner answer or an original direct request in the form above. When existing owner consent specifies the issue number and both roles instead of a URL, supply the canonical issue URL with the recovery command. Wolfpack checks that the original request and recorded answer identify the same issue number and that the URL resolves to the approved mounted repository. Stale completed work can resume its original task when the earlier effects are confirmed. Consent comes from the authenticated owner record. An existing receipt is returned without creating new work. If the record, grants or verified destination are unavailable, nothing is sent.

const base = 'https://github.com/Acme-Labs/Acme-mono/pull/'
export function sentryReviewFixture(pack: string, checkedAt = Date.now()) {
  const row = (issue: string, pr: number, kind: string, state = 'open') => ({
    issue, issueUrl:`https://demo.sentry.io/issues/${issue}`, prUrl:base+pr, evidenceUrl:base+pr+'/files',
    reviewedHead:'a'.repeat(40), observedHead:'a'.repeat(40), kind, state, base:'staging', ci:'failing',
    verdict:pr === 15330 ? 'Invalid email guidance suppresses a false alarm; copied body mentions ACME-WEB-DX.' : 'Improves diagnostics, not the underlying failure.',
    next:'Verify the expected failure and success paths separately.',
  })
  return {pack, repository:'acme-labs/acme-mono', org:'demo', receipt:'5940812b-e0c0-4e68-a9ac-d6cb2d9463c0',
    reviewedAt:checkedAt - 100, checkedAt, provider:'unavailable', rows:[
      row('ACME-WEB-9J',15330,'expected'), row('ACME-AUTH-18D',15331,'diagnostic'),
      {...row('ACME-WEB-DX',15333,'diagnostic'), observedHead:'b'.repeat(40)},
      row('ACME-AUTH-12Y',15329,'diagnostic','merged'), row('ACME-WEB-ES',15328,'diagnostic','merged'),
    ]}
}

# dns-check

DNS records for your domains as two independent public resolvers see them. Give it domains, or set a default list, and it asks Cloudflare and Google over DNS-over-HTTPS, puts their answers side by side and tells an agent whether they agree, whether the name exists, whether DNSSEC validated, what SPF and DMARC say, and whether the values you expect are there.

## Tools

| Tool | Does |
| --- | --- |
| `dns-check.lookup` | Looks up to 10 domains, 6 record lookups at a time, each on both resolvers. Read-only. |

### Input

| Field | Default | Use |
| --- | --- | --- |
| `domains` | the `domains` setting | Up to 10 bare hostnames. A URL is reduced to its host (`https://example.com/a` becomes `example.com`); a trailing dot and a port are dropped; internationalized names are converted to punycode. |
| `types` | `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS` | Any of `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`, `CAA`, `SOA`. |
| `expect` | none | An object from domain to expected value substrings, for example `{ "example.com": ["203.0.113.7", "google-site-verification=abc"] }`. Matched case-insensitively against every record type looked up. A domain named here is looked up even if it is not in `domains`. |

Names are checked strictly: IP addresses, names with spaces, single-label names such as `localhost`, labels over 63 characters, names over 253 characters and names whose last label is numeric are refused. Underscore labels such as `_acme-challenge.example.com` are allowed.

### Output per domain

`status` (`NOERROR`, `NXDOMAIN`, `SERVFAIL`, `MIXED` or `UNKNOWN` across every lookup), `records`, `email`, `expectations`, `flags`, readable `problems` and informational `notes`.

Each record carries `type`, `cloudflare` and `google` (each with `status` from the RCODE, `rcode`, `ad`, `answers` as `{ data, ttl }` and `error`), `values` (the union of both answer sets), `agree` (same status and same set of values; TTLs are ignored) and `ad` (both resolvers set the DNSSEC authenticated-data bit). Answers are normalized so the two resolvers compare: trailing dots are dropped, host names are lower-cased, quoted and split TXT strings are joined, and RFC 3597 hex CAA data is decoded. Only answers of the requested type are kept, so an `A` lookup through a CNAME lists the addresses and the `CNAME` lookup lists the alias.

When `TXT` is requested the tool also looks up `_dmarc.<domain>` and returns `email`: `spf` (the `v=spf1` records), `dmarc` (the `v=DMARC1` record), `dmarcPolicy` (`none`, `quarantine` or `reject`) and `dmarcRecord` (the full comparison).

| Flag | Means |
| --- | --- |
| `nxdomain` | Both resolvers say the name does not exist. |
| `disagree` | Both resolvers answered and their statuses or value sets differ, the `_dmarc` record included. Usually a change still propagating; CDN and geo DNS can also hand the two resolvers different addresses. |
| `expectation_missing` | An expected value is missing from one or both resolvers. |
| `servfail` | A resolver returned SERVFAIL, often broken DNSSEC or unreachable nameservers. |
| `resolver_error` | A resolver could not be reached, timed out after 8 seconds, answered non-2xx or returned something that is not JSON. |
| `spf_multiple` | More than one SPF record, which makes SPF fail. |
| `no_caa` | Info: `CAA` was requested and the name has none, so any CA may issue. CAA is inherited from parent names, so check the apex too. |
| `no_spf`, `no_dmarc` | Info: `TXT` was requested and there is no SPF record or no DMARC record. |

A domain counts as flagged when it has any flag other than the info ones. The summary has one line per domain, for example `✓ example.com: A 203.0.113.7 · both resolvers agree · DMARC p=reject · SPF` or `⚠ example.com: resolvers disagree on A (propagating?)`.

## Sources

| Resolver | Endpoint |
| --- | --- |
| Cloudflare | `GET https://cloudflare-dns.com/dns-query?name=<name>&type=<type>` with `accept: application/dns-json` |
| Google | `GET https://dns.google/resolve?name=<name>&type=<type>` |

Both are public JSON APIs and need no key.

## Settings

| Setting | Type | Default | Use |
| --- | --- | --- | --- |
| `domains` | string | empty | Comma- or space-separated default domains. |

## Permissions

- Network: `cloudflare-dns.com`, `dns.google`.
- No secrets, commands or files.

## Errors

- `setup_required` when no domains are given and the setting is empty.
- `denied` for names that are not domain names, IP addresses included.
- `failed` for more than 10 domains, or when neither resolver can be reached for any lookup. A resolver that fails for some lookups is reported per domain as `resolver_error`, so one bad answer never hides the rest.

## Example prompts

- "Check DNS for our domains and tell me only what is flagged."
- "I just pointed app.example.com at 203.0.113.7. Has it propagated? Use dns-check with expect."
- "Is the TXT verification token google-site-verification=abc123 visible on example.com yet, and what is our DMARC policy?"
- "Look up CAA and MX for example.com and example.org and tell me whether a CA restriction is in place."

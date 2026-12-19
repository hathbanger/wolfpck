# uptime

A site pulse. Give it URLs, or set a default list, and it reports for each one: HTTP status, the redirect chain, latency, content length and the TLS certificate's days to expiry, with flags an agent can act on.

## Tools

| Tool | Does |
| --- | --- |
| `uptime.check` | Checks up to 20 URLs, 5 at a time. Read-only. |

### Input

| Field | Default | Range |
| --- | --- | --- |
| `urls` | the `urls` setting | up to 20; a bare host means `https://host/` |
| `timeoutMs` | 8000 | 1000 to 12000, per URL including redirects and the TLS check |
| `maxRedirects` | 5 | 0 to 10 |

### Output per URL

`status`, `redirects` (each hop's URL, status and resolved `location`), `finalUrl`, `latencyMs` (time to headers on the final hop), `totalMs`, `contentLength` with `contentLengthSource` (`header`, or `body` when the server sends no length; bodies are counted up to 5 MiB), `contentType`, `tls` (`subject`, `issuer`, `validFrom`, `validTo`, `daysToExpiry`, `authorized`, `authorizationError`, `protocol`), `flags` and readable `problems`.

| Flag | Means |
| --- | --- |
| `bad_status` | The final status is not 2xx or 3xx. |
| `cert_expiring` | The certificate expires in fewer than `warnDays` days (14 by default). |
| `cert_expired` | The certificate has expired. |
| `cert_untrusted` | Node's default CA store does not trust the certificate, or it does not match the host. |
| `tls_error` | The TLS handshake failed. |
| `timeout`, `unreachable` | No response within `timeoutMs`, or the connection or DNS lookup failed. |
| `too_many_redirects`, `bad_redirect`, `insecure_redirect` | More than `maxRedirects` hops, a redirect to a non-http scheme, or a redirect from https to http. |
| `private_address` | The host is local or resolves to a private, loopback or link-local address and `allowPrivate` is off. |

The certificate is read with `node:tls` from the final https host, with verification off so that expired and self-signed certificates can still be reported.

## Settings

| Setting | Type | Default | Use |
| --- | --- | --- | --- |
| `urls` | string | empty | Comma- or space-separated default URLs. |
| `warnDays` | number | 14 | Certificate expiry warning threshold. |
| `allowPrivate` | boolean | false | Allow localhost, private and link-local hosts, every hop included. |

## Permissions

- Network: `*`. The point of the tool is to check whatever sites the owner and agents name, so it cannot list hosts in advance. Requests are GETs with no credentials or cookies, only `http:` and `https:` URLs are accepted, URLs with embedded credentials are refused, and private and local addresses are refused on every hop unless `allowPrivate` is on. Turn the extension on only for Packs whose agents should be able to reach arbitrary public hosts.
- No secrets, commands or files.

## Errors

- `setup_required` when no URLs are given and the setting is empty.
- `denied` for non-http(s) schemes or URLs with credentials.
- `failed` for unparseable URLs or more than 20 URLs. Per-site problems are reported as flags, not errors, so one bad site never hides the rest.

## Example prompts

- "Is our site up? Check the default URLs and tell me only what is flagged."
- "Check https://example.com and https://status.example.com and tell me when their certificates expire."
- "Before the launch post, make sure every link in this list answers 2xx and none redirects to http."

# osv-scan

Known vulnerabilities for exact dependency versions, from the free [OSV.dev](https://osv.dev) database. It covers npm, crates.io, Go, PyPI, RubyGems and Maven. For each vulnerable package@version it returns the advisory id, CVE and GHSA aliases, severity, a one-line summary and the first fixed version to upgrade to.

## Tools

| Tool | Does |
| --- | --- |
| `osv-scan.scan` | Scans up to 5,000 packages in batches of 1,000 and fetches details for up to 60 vulnerabilities, 6 at a time. Read-only. |

### Input

| Field | Default | Use |
| --- | --- | --- |
| `packages` | the homebase lockfiles | Up to 1,000 `{ name, version, ecosystem }` objects with an exact version. `ecosystem` is `npm`, `crates.io`, `Go`, `PyPI`, `RubyGems` or `Maven`. Duplicates are scanned once. |
| `ecosystems` | all | Scan only these ecosystems. |
| `minSeverity` | none | `low`, `moderate`, `high` or `critical`. Hides findings below it and reports how many as `filtered`. Findings with unknown severity are always kept. |

Without `packages`, the tool finds the Pack's homebase through `storedWorkspace(ctx.p)` from `wolfpack/extension` and reads whichever of these lockfiles exist at its root:

| Lockfile | Ecosystem | Reads |
| --- | --- | --- |
| `package-lock.json` | npm | The `packages` map of lockfile versions 2 and 3, or the nested `dependencies` of version 1. Exact semver versions only. Links, workspace folders and git or file versions are skipped. Each name@version is scanned once. |
| `Cargo.lock` | crates.io | `[[package]]` entries with a `registry+` or `sparse+` source. Workspace members and git crates are skipped. |
| `go.sum` | Go | Module versions built into the program (lines with a module hash). Versions listed only as `/go.mod`, used for version resolution, are skipped. `+incompatible` is removed. |
| `requirements.txt` | PyPI | `name==version` pins only, including `name[extra]==version` and lines with environment markers. Ranges, wildcards and `-r` includes are skipped. |

If the Pack has no homebase, or the homebase has none of these files, the tool asks for packages. A lockfile that cannot be parsed is reported in `sources` with its `error`, and the others are still scanned.

### Output

| Field | Holds |
| --- | --- |
| `sources` | Each lockfile read (or `input`), its ecosystem, package count and parse error. |
| `scanned`, `byEcosystem` | Packages scanned, in total and per ecosystem. |
| `vulnerable`, `vulnerabilities` | Packages with at least one finding, and the number of findings. |
| `filtered` | Findings hidden by `minSeverity`. |
| `truncated` | Vulnerabilities reported without details because of the 60-detail cap. |
| `notScanned` | Packages past the 5,000-package cap. |
| `findings` | Per package@version, worst first: `package`, `version`, `ecosystem`, `worst` and `vulnerabilities`. |

Each vulnerability has `id`, `aliases`, `severity` (`low`, `moderate`, `high`, `critical` or `unknown`), `cvss` (`score` and `vector`), `summary`, `fixed` (the first fixed version for the version you are on, or null when there is none), `url` (`https://osv.dev/vulnerability/<id>`), up to 5 `references`, `detailed` and `error`.

OSV often lists the same issue under several databases, for example `RUSTSEC-2018-0005` and `GHSA-39vw-qp34-rmwf`. Records that alias each other are merged into one finding under the GHSA id, with the other ids in `aliases` and the highest severity among them.

Severity comes from the advisory's own rating (GitHub's `database_specific.severity`, or the affected package's) and otherwise from its CVSS v3 base score: 9.0 and up is critical, 7.0 high, 4.0 moderate and anything lower low. CVSS v4 vectors are shown but not scored, so an advisory rated only with CVSS v4 is `unknown`.

The summary reads like:

```
Scanned 412 packages (npm 380, crates.io 32): 3 vulnerable.
⚠ high: lodash 4.17.15 — GHSA-35jh-r3h4-6jhm fixed in 4.17.21
⚠ moderate: serde_yaml 0.8.0 — GHSA-39vw-qp34-rmwf fixed in 0.8.4
```

Provenance lists the osv.dev pages of up to 20 findings.

## Sources

| Data | Endpoint |
| --- | --- |
| Vulnerability ids per package@version | `POST api.osv.dev/v1/querybatch`, up to 1,000 queries per request |
| Summary, severity, aliases, affected ranges, references | `GET api.osv.dev/v1/vulns/<id>` |

No account or key is needed.

## Settings

None.

## Permissions

- Network: `api.osv.dev`.
- Files: `<homebase>/package-lock.json`, `<homebase>/Cargo.lock`, `<homebase>/go.sum` and `<homebase>/requirements.txt`, read only, when no packages are named.
- No secrets or commands.

## Errors

- `setup_required` when no packages are named and the homebase has no supported lockfile, or when nothing is left to scan after the `ecosystems` filter.
- `failed` when OSV cannot be reached or rejects the batch query, or when every lockfile fails to parse. When a single detail lookup fails, that vulnerability is returned with `detailed: false` and its `error`.

## Example prompts

- "Run osv-scan on our homebase and list every high or critical vulnerability with the version to upgrade to."
- "Is serde_yaml 0.8.0 safe? What does OSV say, and which version fixes it?"
- "Scan only our Go modules for known vulnerabilities."

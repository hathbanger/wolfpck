---
'wolfpack-desktop': patch
---

When you say to merge once a particular check passes or a particular person approves, the merge now waits for exactly that. Before, it could go in when that check was skipped, ended neutral or never ran. If nothing on GitHub matches what you named, your agent does what you asked for instead and asks you once what should count. This also covers issue batches and pull requests that land by themselves.

If Wolfpack can't read your approval for over an hour, or the pull request now goes into another branch, you get one card about it instead of a merge that waits in silence. Not now on that card holds the merge.

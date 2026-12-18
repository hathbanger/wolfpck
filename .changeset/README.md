# Changesets

A pull request that changes what people get in Wolfpack adds a changeset: a small Markdown file that says how big the change is and one line for the changelog.

```sh
npx changeset
```

Pick `patch` for fixes, `minor` for new features and `major` for changes that break existing Packs, profiles or extensions. Write the summary for someone using Wolfpack, not for the code reviewer. Docs-only and test-only changes don't need one.

The **Version** workflow keeps a "Version Wolfpack" pull request open that applies every pending changeset to `package.json` and `CHANGELOG.md`. Merging it starts the **Release** workflow, which tags `v<version>` and publishes the Mac app ([docs/Releasing.md](../docs/Releasing.md)).

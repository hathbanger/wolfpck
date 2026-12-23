---
"wolfpack-desktop": patch
---

Behavior reviews of a pull request now run selected Jest and Vitest tests with the repository's locked pnpm packages, and their Node suites can retry with the trusted offline npm lock, just like ordinary checks.

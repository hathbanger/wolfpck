---
title: Extensions
description: Install a plugin in one line, or write your own tool in about twenty lines of TypeScript.
nav: Extensions
group: Connect
sources: docs/Extensions.md
ask:
  - Write a Wolfpack extension that wraps an API I use.
  - Review an extension's code before I install it.
---
Extensions give agents new tools. Browse them at [wolfpck.app/plugins](https://wolfpck.app/plugins/).

```sh
wolfpack ext catalog
wolfpack ext install uptime
wolfpack ext enable uptime --all
```

You see the version, source, SHA-256 and declared permissions before anything installs.

**Extensions are not sandboxed.** They run with the server's full access, and the permissions they list are the author's word. Install only code you trust.

## Write one

```sh
wolfpack ext new hello --dir ~/src
wolfpack ext test ~/src/hello
wolfpack ext install ~/src/hello
wolfpack ext enable hello --all
```

`ext new` gives you a working tool and a test. The tool is this:

```ts
import { defineExtension, z } from 'wolfpack/extension'

export default defineExtension({
  tools: {
    'hello.hello': {
      group: 'Extensions', label: 'hello', verb: 'read',
      description: 'Greet someone by name.',
      input: { name: z.string().trim().min(1).max(80) },
      output: z.object({ greeting: z.string() }),
      run: async (args, ctx) => {
        const greeting = `${String(ctx.settings.greeting)}, ${args.name}.`
        return { summary: greeting, data: { greeting } }
      },
    },
  },
})
```

Tool names start with your extension's id. Write `description` for the agent: it's how they decide to call it.

Extensions can also add prompts, background workers, database tables and commands. [Full authoring guide](https://github.com/hathbanger/wolfpck/blob/main/docs/Extensions.md#for-authors).

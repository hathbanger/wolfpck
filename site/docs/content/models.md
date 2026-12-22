---
title: Models
description: Choose a model per agent, from ChatGPT sign-in to API keys to models running on your own Mac.
nav: Models
group: Use
sources: README.md, docs/Guide.md
ask:
  - Which of my agents could use a cheaper or local model?
  - Set up a local Ollama model for one of my agents.
---
Every agent can use a different model. Click the model name at the top of a chat to switch.

| Provider | How you connect |
| --- | --- |
| **Codex** | Sign in with ChatGPT |
| **Claude Code** | Your local Claude Code |
| **Gemini** | Through Antigravity |
| **OpenAI, Anthropic, OpenRouter** | An API key |
| **Vercel Token Pass** | A key for Vercel's gateway |
| **Ollama** | Nothing. It runs on your Mac |

## Go fully local

```sh
ollama pull llama3.2:3b
wolfpack agent create --pack "My Pack" --name Moss \
  --role "Summarises notes" --provider ollama --model llama3.2:3b
```

Small local models are fine for summaries. Work with many tool calls needs a stronger one.

## Let the data choose

**Gauge** tests models against your own work and **Meter** suggests a better fit. If you opt an agent in, its read-only work goes to whichever model passes those checks for cost or speed. When a subscription hits its limit, work can fall back to another model.

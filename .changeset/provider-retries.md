---
"wolfpack-desktop": patch
---

Agents on OpenRouter, Token Pass, Ollama and API-key models now ride out a brief provider outage or rate limit instead of failing the job. Wolfpack retries up to four times, waits as long as the provider asks (up to a minute) and counts each try against the job.

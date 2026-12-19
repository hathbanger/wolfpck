# model-radar

Keeps a Pack current on LLMs. It reads OpenRouter's public models list (about 480 models from every major provider) and answers two questions: what is new or about to be retired, and which models fit a job and what they cost. Prices are converted from OpenRouter's USD-per-token strings to USD per 1M tokens.

## Tools

| Tool | Does |
| --- | --- |
| `model-radar.new` | Models added in the last `days`, newest first, and models OpenRouter retires within 30 days. Read-only. |
| `model-radar.compare` | Named models side by side, or the 10 cheapest (largest-context, newest) models that meet your needs. Read-only. |

Each call fetches `GET https://openrouter.ai/api/v1/models` once, with no credentials.

### `model-radar.new` input

| Field | Default | Use |
| --- | --- | --- |
| `days` | 14 | 1 to 90. |
| `providers` | the `providers` setting, else every provider | Up to 20 OpenRouter id prefixes, for example `openai`, `anthropic`, `google`, `x-ai`, `deepseek`, `qwen`, `mistralai`, `meta-llama`. A prefix with a slash, such as `openai/gpt-5`, matches the start of the id. |

The output has `models` (newest first), `expiring` (models from the same providers whose `expiration_date` is within 30 days, soonest first, including any already past it), `count` and `catalogSize`.

### `model-radar.compare` input

| Field | Default | Use |
| --- | --- | --- |
| `ids` | none | Up to 12. An exact id (`anthropic/claude-sonnet-4.5`) matches only that model; anything else matches every model whose id or name contains it, case-insensitive. At most 12 models come back, taken in turn from each query's best matches by `sort`, so a broad query cannot crowd out the others. |
| `sort` | `price` | `price` (input plus output per 1M, cheapest first, unknown prices last), `context` (largest first) or `newest`. |
| `needs` | none | Any of `tools`, `reasoning`, `vision` (image input) and `structured_outputs`. Applies with or without `ids`. |
| `providers` | with `ids`: none; without: the `providers` setting | Same prefixes as above. |
| `paidOnly` | `false` | Leave out `:free` variants and other zero-priced models. Free variants are usually rate-limited, and without this they fill the top of a price ranking. |

Without `ids`, the tool ranks every model meeting `needs` and returns the top 10. Models past their expiration date are left out, and so are models with an unknown price (OpenRouter's `-1`, used for routers such as `openrouter/auto`) when sorting by price. The output has `models`, `eligible` (how many qualified), `truncated`, and with `ids`, `matches` (which models each query matched) and `missing` (queries that matched nothing).

### Fields per model

`id`, `name`, `provider`, `created` (ISO), `contextLength`, `maxOutput` (top provider's max completion tokens), `inputPerM` and `outputPerM` (USD per 1M tokens; `0` is free, `null` is unknown), `input` and `output` modalities, `tools`, `reasoning` (`reasoning` or `include_reasoning` supported), `structuredOutputs`, `knowledgeCutoff`, `expires`, `expiresInDays` and `url` (`https://openrouter.ai/<id>`). The first 10 URLs are returned as provenance.

Summary lines read `anthropic/claude-sonnet-4.5 1M ctx $3/$15 per 1M, tools, reasoning, vision`.

## Settings

| Setting | Type | Default | Use |
| --- | --- | --- | --- |
| `providers` | string | empty | Comma- or space-separated default provider prefixes. Empty means every provider. |

## Permissions

- Network: `openrouter.ai`.
- No secrets, commands or files.

## Errors

- `failed` when openrouter.ai cannot be reached, answers anything but 200, rate limits, or returns something other than a JSON models list; also for malformed provider prefixes. Input outside the ranges above is refused before the call.

## Example prompts

- "What models came out this week from openai, anthropic and google? Flag anything with a bigger context window than what we use now."
- "Compare claude-sonnet-4.5, gpt-5 and gemini-2.5-pro on price and context."
- "Find the cheapest paid model with tools, reasoning and vision, and tell me if any model we depend on is being retired this month."

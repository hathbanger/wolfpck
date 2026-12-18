# Live messages in chat

Use a card when a result, progress, or a meaningful next action should stay in one place. For a quick answer, use text. Lead with the result and primary action; put supporting material in a `section` labeled Details.

## Normal wolf tool: `chat.live_message`

Create in the invoking chat, as the invoking wolf. Use a fresh UUID per intended write and retry the same input with the same UUID. For example:

```json
{"operation":{"action":"create","requestId":"43132765-5487-46ba-9788-bb085335f2eb","body":{"title":"Workshop cleanup","status":"working","summary":"Four builds are ready for verification.","blocks":[{"key":"count","kind":"metric","label":"Builds","value":"4"},{"key":"evidence","kind":"section","label":"Details","blocks":[{"key":"scope","kind":"text","text":"Completed builds only"}]}]}}}
```

`get` takes an `id` from this chat. `update` takes `id`, `requestId`, `expectedRevision` and `body`. `update_block` takes `id`, `requestId`, `expectedRevision` and one `block` with a key already in the card; it keeps all other blocks. On a conflict, read the card before retrying. Only the author can update an agent card. `save_layout` takes `id` and `name`; `get_layout` takes `name`. Pass the `template` name on a new `create` and supply fresh body data with the same keyed block structure. Saved layouts only contain keys and kinds, scoped to their author and Pack. Do not put private values in keys, labels, prose, or instructions.

Each block needs a unique `key`. Supported kinds:

| Kind | Fields |
| --- | --- |
| `text` | `text` |
| `metric` | `label`, string `value` |
| `progress` | `label`, numeric `value` (0–100) |
| `list` | `label`, string `items` |
| `table` | `label`, string `columns`, string-array `rows` |
| `section` | `label`, `blocks` (leaf blocks only) |
| `source` | `label`, `source` (see below) |

Source references contain a `kind` and `id`: `task` for a task's state, `watch` for the watch's last verified GitHub state, `audit` for owner-visible Team Audit state, or `app_task` for a task receipt in a supported installed app (also supply `app`). A bound value is resolved on read, not saved in the card or template. Task, watch, and app receipt bindings are limited to the matching chat/member; a missing grant or deleted source hides the bound field. Watch outages retain the previous verified state and timestamp. Team Audit bindings expose state only, never the audit report.

Buttons take an `id`, `label` and `kind`: `open_chat` takes a `thread`; `open_evidence` takes an allowed HTTPS evidence `url`; `refresh_source` takes a bound watch block's key as `block`; `ask_agent` takes a personal `thread` and an `instruction`. The last operation requires a separate owner click and uses the task engine. An unchanged agent action retains its receipt across card updates. A changed action must be selected again. The resulting task status appears on the original card.

## Connected Pack MCP: `wolfpack_live_message`

The existing operations are unchanged: `create` takes `thread`, `app`, `body` and `requestId`; `update` takes `id`, `expectedRevision`, `body` and `requestId`; `get` takes `id`; `changes` takes optional `after` and `thread`. Pass the same rich `body` as above, e.g.:

```json
{"action":"create","thread":"b753e48c-f3f2-40d2-bd14-29b61a04c9f8","app":"Release desk","requestId":"edb57a31-0f8d-4ad5-aca0-1104b62072ed","body":{"title":"Release queue","status":"working","blocks":[{"key":"pending","kind":"metric","label":"Pending","value":"4"}]}}
```

Use a real personal thread from `wolfpack_pack`. The Pack MCP grant does not identify an agent/chat audience for private bound values: present and historical MCP replies omit those fields, and agent-authored cards are private to their chat. Existing native-card redactions and MCP-authored literal content remain unchanged.

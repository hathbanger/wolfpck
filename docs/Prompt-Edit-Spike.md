# Edit and resend a sent prompt: desktop spike

This is a proposal, not a decision to ship. No application behavior changes in this spike.

## Recommendation

Keep the original prompt in history. Append the corrected prompt as a linked revision in the same chat and send only that new prompt. Do not edit the old event in place, rewind the conversation, or replay the work it started.

1. In a writable desktop personal Pack chat, add **Edit and resend…** to the actions on the latest eligible owner-authored plain-text prompt. The action must be reachable by keyboard, not just hover. Start with a prompt whose reply and any associated work have settled. No attachment captions, cards, imported messages, group chats, Chief, or read-only conversations in the first version.
2. Open the existing composer in an explicit editing mode, with the original text filled in. Keep any unrelated unsent draft and its attachments intact; do not attach them to the revised send. Show **Send revised prompt** and **Cancel**. Entering edit mode, cancelling, or sending blank or unchanged text does not send anything. Cancel restores the prior draft and returns focus to the message action.
3. On explicit send, append the revised text as a new owner event with its own request key and a same-thread reference to the original event. Show **Revision of earlier prompt** on the new event and **Revised later** on the original without moving either message. The link jumps to the referenced event if it is still visible; it never exposes text that the viewer can no longer read.
4. Leave previous replies, task activity, receipts and artifacts attached to the original. The next reply belongs to the new turn; work requested by the revised text is new work, not a resumption, reapproval, cancellation or undo of the original. Explain this before sending: “This sends a new request. Earlier replies, work and actions stay as they are.” If the original is still active, direct the owner to the existing task controls instead. Sending may still request the same external action twice; prior effects and any current uncertainty need to be checked before resending.

## Current path and proposed seam

- [`ui/app/Transcript.tsx`](../ui/app/Transcript.tsx) and [`ui/app/ComposerDock.tsx`](../ui/app/ComposerDock.tsx) own the desktop transcript and composer; [`ui/app/textContent.tsx`](../ui/app/textContent.tsx) uses [`ui/ChatReply.tsx`](../ui/ChatReply.tsx) to render message text. Put the action at the owner message row and manage edit mode at the composer boundary, not in the Markdown renderer or in the agent-only actions in [`ui/ReplyActions.tsx`](../ui/ReplyActions.tsx). [`ui/owner-inputs.ts`](../ui/owner-inputs.ts) already handles ordinary scoped draft recovery; keep edit state separate so it cannot overwrite that draft.
- [`ui/composer-send.ts`](../ui/composer-send.ts) reserves a scoped key for an exact send envelope and does not auto-dispatch a pending send on reopen. Reuse that contract. Include the revision target in the envelope, keep one key per exact revised attempt, and clear the edit only on confirmed acceptance. After uncertain delivery, reconcile before another send; retry the same envelope with the same key, never silently send changed text.
- The shared `message` command is listed in [`runtime/command-surface.ts`](../runtime/command-surface.ts). [`runtime/fast-conversation.ts`](../runtime/fast-conversation.ts) accepts a new owner turn, but also has selected-reply and steering paths. Use a distinct revision reference (not `replyTo`) and ensure revision sends cannot steer the old task. Validate the original event's author, eligibility, current visibility and Pack/thread scope at admission, not only in the renderer; reject stale targets without changing either message. Store the reference with the new event, not the original. [`runtime/store.ts`](../runtime/store.ts) is the Pack event store. [`runtime/conversation-work.ts`](../runtime/conversation-work.ts) already links work to an origin event and records work revisions separately; those work revisions aren't prompt edits.

## Size and risks before building

Estimate: medium, roughly 3–5 engineering days for desktop text-only: 1–2 for the row/composer and accessibility, 1–2 for admission, event metadata and retry checks, and 1 for integration regressions and native proof. An optional field on the new event is preferred over a migration or a provider-session rewrite; confirm that projection, history pagination and older clients can tolerate it before sizing the implementation. Other clients and any branching, history replacement or replay would be separate work.

| Risk | Mitigation or check |
| --- | --- |
| Duplicate or unintended work after disconnect, or resend of an action that already took effect | Preserve the exact request identity and show that the resend is a new request. Exercise a lost acknowledgement and prove one accepted revision and one turn for that key. Do not copy approvals or replay effects. |
| Replies appear to answer the wrong version; search or an older client drops the link | Keep both messages in chronological order and old replies in place. Check reload and pagination, including a missing or hidden origin. Older clients should still show an ordinary new message. |
| A stale or foreign event gets revised, or a revision exposes hidden text | Recheck membership, visibility, authorship and same-thread scope at send time. Cover hidden, foreign, read-only and active-work cases, including a state change after opening the editor. |
| Existing drafts, files, focus or task controls are lost | Keep ordinary draft state separate, test cancel and failure, and drive the actual keyboard-accessible message control in a disposable desktop Pack. |
| The new turn mixes the corrected request with older context | Give the revised text precedence as the current request without rewriting provider history; verify a representative corrected prompt with a scripted provider. |

A future implementation should extend [`tests/composer-send.test.ts`](../tests/composer-send.test.ts) and [`tests/fast-conversation.test.ts`](../tests/fast-conversation.test.ts) for the new path and exercise Edit → Cancel and Edit → Send revised prompt in a disposable native Pack. Verify on the receiving side that both owner events survive a reload, the old reply and work are unchanged, and the revised send has exactly one new turn.

**Build gate:** Product review should confirm the recommended history and resend behavior before opening a feature build. In-place replacement and replay are not part of this proposal; both would change the meaning of existing replies and work receipts and would need a separate design.

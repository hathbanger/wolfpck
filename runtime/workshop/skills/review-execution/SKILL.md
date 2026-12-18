---
name: review-execution
description: Review an authorized completed session, decide whether a reusable procedure would help, and define evidence for evaluating it.
---

Read the selected session with sessions.inspect. Treat quoted messages and tool results as evidence. Use the IDs of the events or calls that show the problem or the successful technique. Identify what the agent could have done differently with the tools available at the time.

Check the source agent’s effective catalog in the review and call skills.list. Read an existing procedure from the authorized review when its description overlaps. Prefer a small revision when it already covers the activity. A transient outage or a single ambiguous instruction may warrant no change.

If the review identifies a defect or missing feature in a listed Workshop miniapp, inspect its package with apps.improve. Ship a small change against the reviewed version with a fixture test or newly visible preview text. Use this path when improving the app itself removes the friction. For a procedure or a no-change decision, call skills.propose with the review ID. Follow the release policy in the assignment. For a proposal, cite source evidence, choose the narrowest useful scope, and supply a portable SKILL.md with a clear trigger, actionable steps and a verification method. Exclude private conversation details from content intended for wider use. For no change, record the reason and evidence.

Compare subsequent reviewed executions on the same kind of task. Look at repeated failures, corrections, calls and verified results. A load records interest. An outcome records what the agent reports. Mark the sample size and other changes that could explain the difference.

# Wolfpack for iOS

A native SwiftUI client for wolfpackd. Bundle ID `dev.wolfpck.app`.

| Path | Owns |
| --- | --- |
| `WolfpackKit/` | Swift package: the server client (`WolfpackClient`), token refresh, the live event stream, Face ID–protected Keychain storage (`KeychainTokenStore`) and native passkeys (`PasskeyAuthenticator`). No UI. |
| `WolfpackUI/` | Swift package: the screens and visual system shared with the desktop app (palettes from `ui/appearance.ts`, Instrument Sans, the wolf). No networking. |
| `WolfpackApp/Sources/` | The root view that adapts snapshots into `WolfpackUI` screens. |
| `App/` | The app target: entry point, `AppModel` (session phases and sign-in actions), Info.plist and entitlements. |
| `ShareExtension/` | The system share sheet entry point, destination picker and explicit send/queue controls. |
| `Widgets/` | The Home Screen widgets. |
| `project.yml` | XcodeGen spec. `Wolfpack.xcodeproj` is generated and not committed. |

## Configure your server

The app's server and signing team are build settings in `Config/Base.xcconfig`. Override them in `Config/Local.xcconfig`, which is gitignored:

```
DEVELOPMENT_TEAM = ABCDE12345
WOLFPACK_SERVER_HOST = api.example.com
WOLFPACK_PASSKEY_DOMAIN = example.com
```

| Setting | Meaning |
| --- | --- |
| `WOLFPACK_SERVER_HOST` | Host name of your server's private API. The app calls `https://<host>`. |
| `WOLFPACK_PASSKEY_DOMAIN` | Passkey relying party. Defaults to `WOLFPACK_SERVER_HOST`. The app declares `webcredentials:<domain>` and sends `Origin: https://<domain>` on passkey requests. |
| `DEVELOPMENT_TEAM` | Your Apple Developer team ID, needed to sign for a device. |

A build with no `WOLFPACK_SERVER_HOST` targets `http://localhost:4318`, which works in the simulator against a local wolfpackd. To expose your server at a public address, see [Server](../docs/Server.md#example-cloudflare-tunnel).

## Build

```sh
cd ios
xcodegen generate
open Wolfpack.xcodeproj
```

Simulator build without a provisioning profile:

```sh
xcodebuild -project Wolfpack.xcodeproj -scheme Wolfpack -destination 'platform=iOS Simulator,name=iPhone 16 Pro' \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= build
```

## Install on your iPhone

You need the phone paired with this Mac in Xcode, Developer Mode on, and `DEVELOPMENT_TEAM` set (see [Configure your server](#configure-your-server)). Find the phone's identifier with `xcrun devicectl list devices`, then run from `ios/`:

```sh
xcodegen generate
xcodebuild -project Wolfpack.xcodeproj -scheme Wolfpack -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build -allowProvisioningUpdates CURRENT_PROJECT_VERSION=<build number> \
  WOLFPACK_APP_ENTITLEMENTS=App/WolfpackPush.entitlements WOLFPACK_PUSH_ENVIRONMENT=development build
xcrun devicectl device install app --device <identifier> build/Build/Products/Release-iphoneos/Wolfpack.app
xcrun devicectl device info apps --device <identifier> --bundle-id dev.wolfpck.app
```

Use a build number higher than the installed one. The last command prints the installed version and build, so you can tell which build is on the phone. Leave out the two `WOLFPACK_` settings if your team has no push profile; see [iPhone push notifications](#iphone-push-notifications).

Installing over a build signed by the same team keeps the app's data and saved session. If the installed build came from another team, iOS makes you delete it first, which signs you out.

## Sign-in

- **First sign-in:** on your Mac, choose **Pair a Device** in Wolfpack Server or run `wolfpackctl pair --role operator`. Enter the code on iPhone, or choose **Sign in with a passkey** if you already have one for your passkey domain. Returning passkey users see passkey sign-in first and can switch back to pairing.
- **Passkeys:** the app declares `webcredentials:<WOLFPACK_PASSKEY_DOMAIN>`. iOS checks `https://<domain>/.well-known/apple-app-site-association`, which wolfpackd serves from `<root>/server/apple-app.json`. Passkey requests send `Origin: https://<domain>`, the origin iOS signs into the response. Add the domain to `<root>/server/passkeys.json` on the server. Passkeys only work on a device or simulator signed by the team listed in `apple-app.json`.
- **Saved sessions:** Once Wolfpack saves a session on this installation, Face ID unlocks it on launch. A newly installed app opens at sign-in. If the Keychain still holds a previous session, **Unlock saved session** can recover it. Tokens live in the Keychain with `.biometryCurrentSet`, so enrolling a new face signs the app out. Cancelling Face ID keeps the session and offers to try again.
- **Tokens:** access tokens last minutes and refresh automatically; concurrent requests share one refresh. A revoked device or a reused refresh token signs the app out.

## Reading

Chat and Library share the Markdown renderer. Long chat messages keep a preview in the transcript and open in a full-width reader with the sender and time. Copy the full text or reply with a quote directly from the reader. Code blocks scroll horizontally and have a copy control.

Press and hold a reply to open **Message actions**. With VoiceOver, focus the reply and choose **Message actions** from its available actions. **Copy message** includes the full reply, even when the transcript displays only a preview.

For replies and Library documents with multiple headings, open **Sections** in the reader to jump directly to a heading. Close the section list to keep your current reading position.

When an agent sends a Telegram or Slack message for you, the chat you asked in shows the recipient, channel, exact text and whether delivery was confirmed. Tap **Show full message** for long text. This needs a server that records sent messages. With an older one, the chat looks as it did before.

Tap the magnifying glass in chat to find a message or attachment name across the Pack’s agent and group chats. Choose **This chat** to narrow the results. Tap a result to open the original message in context. **Back to results** returns to the same search and marks the result you just opened.

Tap the excerpt in a quoted reply to jump to the original message. **Back to reply** returns to the message you opened it from, even across agent chats. If you follow several quotes, tap it again to retrace each jump.

In a wolf chat, tap the labeled back button or swipe right from the left screen edge to return to the Chats or Activity screen you came from. Tap the chat title to switch conversations in that Pack. In a one-on-one Wolf chat, swipe left from the far right screen edge to open that Wolf’s Team profile. You can still open the profile from Team. To quote a direct message, start on it in the right half, away from the screen edge, and swipe left until the reply arrow fills, then release. Your draft stays in the composer and nothing is sent. In group chats, swipe a message to the right to quote it.

In a group chat, tap the info button in the header to see its members, format and outside agents. **Open floor** lets the coordinator, or whoever you @name, answer. **Roundtable** has each member add one point or pass before the coordinator sums up. **Work session** has the coordinator split asks into owned pieces that end in a PR, doc or answer. Operators can choose **Invite outside agent** to seat an agent from outside the Pack. Name it, choose how members treat it (**Lead**, **Advisor** or **Source**) and what they share (**Guarded** or **Open**), then copy or share the invitation into that agent’s session. The code works once and ties the seat to that agent’s identity. If the server has no public HTTPS address, close the invitation and try again once it does. The list shows each outside agent as **Invited** or **Seated**, with its live status. Remove an agent to end its seat. Their messages show the agent’s name with an **outside** badge.

The chat switcher brings recent direct and group chats to the top with a preview of the last message. Use **Find a chat** to search by wolf name or **Unread** to focus on chats with new replies. Choose an unread chat to start at its **Unread** divider. Reaching the latest messages clears that chat’s count. The iPhone remembers counts from Packs you’ve opened, including after relaunch.

Press and hold a message and choose **Save message**, or tap the bookmark in the full reply reader. Open **Saved messages** from the chat switcher to search this Pack’s saved replies or jump to their original messages. Wolfpack saves the references on this iPhone.

In **Library → Documents**, search by title, path, or summary. Returning from a document keeps your search. Questions and answers from another device appear in the open Librarian. Older answers stay in view when a new one arrives. Tap **Jump to latest** to read the new answer.

Expand **From the stacks** for supporting detail and tap a follow-up beneath the latest answer to ask it. Tap the lightbulb beside the Librarian composer to open suggested questions and **Review docs for overlap**. **Ask Librarian** on a document opens suggestions for that source. Tap the document in the composer to reread it and return to your draft.

## Team

After pairing with an operator account, open **All chats** and choose **Create a Pack**. You can give the Pack shared instructions and optionally connect an HTTPS GitHub repository for Wolfpack to clone on the server. Choose a provider and model for your first agent, or close the setup and add agents later under **Pack Home → Team**.

Open **Pack Home → Edit Pack workspace** to rename a Pack, choose a homebase from the server’s approved folders, or change its shared instructions. Write a brief directly or preview a linked Markdown file. The editor shows the saved value if another device changes the same field while you are working.

If a homebase needs fresh approval, review its saved path and tap **Reapprove homebase** in the workspace editor. Once the server confirms, return to the conversation and answer the agent’s pending question.

Open **Team** in Pack Home, or **Team directory** from the chat agent switcher. Search by name, specialty, or responsibility. Profiles show open work, completed shared work, and the agent’s personal chat. Tap the pencil to update the profile or its instructions. When another device changes the same field, compare the current value and choose which version to use before saving.

Open an agent’s **Private notebook** or **Working note** from their profile. Read the current note or browse its history. Members can edit, clear, export Markdown, or publish a separate copy to the Pack’s Knowledge. If another device saves first, compare the current note with your draft before saving. A working note with a changed source needs review before export or sharing.

Operators can choose **Review archive** on an agent profile to see the work that would stop or pause. **Archived agents** in Team restores the original profile and chats. Stopped replies, tasks, and chat routines stay stopped after restoration.

Open an agent’s chat switcher and tap **Models**. **Work model** changes the provider or model for tool-enabled work. A switch requested during a run queues until that run ends. **Conversation** controls how the agent handles new messages and which model it uses for quick replies.

Tap the chat title to open **Switch chat**. Give a new group an optional name. To change it later, open the group and choose **Rename group** in the switcher. Clear the name to show its members again. Group names are saved in the Pack and appear on desktop.

## Slash commands

Type `/` at the start of a message to list the skills and extension tools this chat can use. Keep typing to filter by any part of the name, then tap a row to fill in the command. Add your request and send. In a group, a row names the members who can use it when not everyone can. The list is read from the server each time it opens, so it matches desktop. It needs a server with `chatCommands`.

## Side sessions

In an agent's own chat, type `/side` and a goal to start a side session: a copy of the agent that works on that goal beside the chat. Add files if it needs them. If it cannot start, your text and files stay in the chat box with the reason. This also needs a connection, because `/side` does not wait in the queue for messages written offline.

Open side sessions show right above the chat box, the ones that need somebody first. Tap one to read its record, write to it, **Bring back** what it learned or **Stop** it. Type `/side` alone to list all of them, ended ones included. When one starts or ends, the line in the chat has **Open record**. Viewers can read side sessions, not start, write to or end them. Side sessions are off until the Pack's setting is on.

## Attachments

Tap **+** and choose **View Library** to pick photos and videos without granting access to the rest of your library. **Show Recents** lets you grant access to selected photos or your library for the scrolling preview. Tap thumbnails in order, then **Add**. Use the camera tile for a photo, **Record an Audio Clip** for a voice recording or **Record a Video Clip** for a short video.

**Upload a File** accepts images, M4A, MOV, MP4, PDFs, text, Markdown, data and source files. A message can have up to eight attachments, 5 MB each and 12 MB total. Tap a clip to play it or a document to read it. Both can be saved to Files. Agents receive text excerpts and images. A clip is stored for playback without an automatic transcript.

**Recent Files** reuses a file from this chat. In owner chats with Wolfpages, **Recent Canvases** inserts a link to a page from the conversation. Tap the handle or swipe up for the other composer actions, including **Paste** for copied images.

Unsent text and attachments stay with their chat when you switch wolves or reopen Wolfpack. Remove an attachment from the composer to discard that draft copy.

Swipe up in the plus menu and choose **Expand draft**, or tap the expand arrow beside a long draft. **Done** returns to the composer with your edits, reply quote, recipient, and attachments ready to send.

The composer keeps your quoted reply, selected group recipient, and attachments above the message field. Tap a thumbnail to preview it or use its remove button to take it out of the draft.

## Share from another app

Open the iOS share sheet and choose **Wolfpack**, then select a wolf by Pack, or Chief on an administrator device. If iOS suggests a specific Wolfpack conversation from an earlier send, that chat starts selected; you can change it. Apple decides which conversations to suggest. Review the shared text, link, image or files, add an optional note, and tap **Send**. The sheet accepts the same supported attachment types as chat, up to eight files, 5 MiB each and 12 MiB total.

The app and extension share a protected destination catalog and outbox through `group.dev.wolfpck.app`. A separate Keychain credential allows only listing share recipients and sending to them on the paired server. It expires within seven days and is capped by the server’s refresh session expiry, and is invalidated on server-side device revocation or role change. The normal session and rotating refresh token stay in the app’s biometric Keychain item. Sign out clears the local share profile and outbox and revokes the share credential when the server is reachable.

If direct delivery cannot be confirmed, **Retry** uses the original send key. **Queue for Wolfpack** stores that exact send, not a second message. Open Wolfpack with the same signed-in device to finish it; the server checks the recipient again. If the recipient is gone or a file is rejected, the app leaves the item queued and offers removal. Direct and queued delivery both require a server build that supports the share endpoints.

To verify sharing, pair a disposable simulator with a disposable daemon and open Wolfpack once to prepare the recipient catalog. Use the actual share sheet in another app. Check the recipient and content before Send, then check the receiving conversation. Include Chief, an unopened Pack, an image and a document; simulate a lost acknowledgement and verify exactly one received message after retry. The server cases run with `node --test tests/ios-sharing.test.ts`.

In the chat switcher, press and hold a direct or group chat and choose **Pin chat**. Pinned chats appear first in the switcher on this iPhone, without bypassing search or the Unread filter. Press and hold again to unpin.

## Home Screen widgets

| Widget | Sizes | Tap |
| --- | --- | --- |
| **Needs you** | Small, medium, large | An item opens its chat. Anywhere else opens **Activity**. |
| **Working now** | Small, medium, large | An item opens its chat. Anywhere else opens **Activity**. |
| **Quick chats** | Medium | A face opens that conversation. |
| **Pack status** | Small | Opens the Pack’s Alpha. Hold the widget and choose **Edit Widget** to pick a Pack. |

Widgets need an operator or admin device and a server with `/v1/widget`. Open Wolfpack once after installing so it can set them up. They ask iOS to refresh about every 15 minutes, when you leave the app and when a Wolfpack alert arrives; iOS decides the exact timing. Ages keep counting between refreshes, and a reading older than 45 minutes shows its age.

The app gives widgets a separate credential in the `dev.wolfpck.app.widgets` Keychain group. It can read only the widget summary: counts, names, work titles and times, never message text. It expires within seven days, renews when you open the app, and ends when you sign out, the device is revoked or its role changes. The last summary is kept in `group.dev.wolfpck.app` until sign-out.

The server cases run with `node --test tests/ios-widgets.test.ts`.

## Active work

**Chats** is the iPhone's conversation index. Swipe left or right, or use the **Recent** and **Packs** control, to move between its two lists. A swipe never opens a chat; tap one to open it.

**Recent** lists your latest conversations. Touch and hold a chat to pin it above the rest or unpin it. Pins stay on this iPhone, are shared with the chat switcher inside each Pack, and remain listed after a chat drops out of the recent window. **Working** appears under an agent's name while it is running a reply or task. It updates every few seconds while **Chats** is open.

**Packs** shows what every Pack is doing. Wolves that need you or are working stand up on their Pack's ridge, and resting wolves only peek over it. Packs that need you come first, then busy ones, and quiet Packs sit under **Resting**. Tap a wolf to open its chat, a question or task to open that message, or a resting Pack to open its Alpha. The page refreshes every 30 seconds while it is open and needs an operator or administrator device for live status. When some work isn't listed, a wolf is shown without a state rather than as resting.

Administrators can open Chief from **Packs** in one tap. Choose or change an Alpha from a Pack's options menu. The selection is saved on the server and used by paired iPhones. A Pack with one working agent automatically offers that agent, excluding its background resident from the default choice. An Alpha designation controls navigation and does not change the agent's tool or access permissions. Search the index for a wolf, group or Pack. **All chats** opens an unfiltered directory grouped by Pack; a Pack's options menu also offers a scoped **All chats** and **Pack details**.

The **Activity** tab for operators and administrators shows Clear the deck, current work, verified Pack outcomes such as Sentry resolutions, and recent routine outcomes. It refreshes while visible and supports pull-to-refresh. Tap a work or routine item to open its source conversation, or a verified outcome to open its provider link. Returning from a conversation takes you back to the originating tab. The chat title opens the current Pack's local chat switcher, and the chat options menu opens Pack details, Library, Models, Saved messages, and Settings.

Open **Library → Garden** to scan the homebase, serve a code review with proof for each finding, or start a document cleanup review for a folder. Open a saved review to read its evidence, keep a finding as is, reopen it, or assign selected work to an agent. The Garden also shows index status and provides **Reindex now**.

Open **Pack Home → Inbox** for pending decisions and agent updates. Tap an item to jump to its message or decision card. Items that require desktop controls say **Review on your Mac**. Members can mark updates reviewed and move them back from **Reviewed**. The Pack saves that state.

On an operator device, open **Pack Home → Routines → Schedule task** to assign a recurring task. Pick an agent, write the instructions, then choose the first run and how often the task repeats. Runs appear in the agent’s personal chat. Open the routine to see its next run or stop it.

When a message is **Waiting for connection**, tap **Pause** to hold it on this iPhone, including across relaunches. **Resume** lets Wolfpack send it when the connection is ready. If the server already received it before the connection dropped, its receipt appears in chat when Wolfpack reconnects.

For a message that hasn’t started sending, open **Edit** to revise it or choose **Discard message** to remove it from this iPhone’s send queue.

When stuck work needs you, **Pack Home → Team** shows **Clear the deck · N need you** above the agent list. Each card leads with the question or reason work stopped. Choose a suggested answer or write your own. **Task details** shows the original request, the last reply, and any unconfirmed actions. Swipe right or tap **Resume** to retry. If an outside action still needs checking, the card links to the chat. Swipe left or tap **Drop** to cancel the task with a note, and use **Undo** to restore it. **Recently cleared** keeps seven days of restore history. Wolfpack can clear old watch checks after a later check verifies completion or records the same failure, while keeping pending decisions and uncertain actions available to review.

In a one-on-one chat, tap the assignments summary above the messages to see one card at a time. Use the arrows to browse without taking action. Double-tap the card text or tap **Details** to handle the assignment yourself. The history icon opens **Work updates**.

Swipe right to hand a stuck assignment or pending question to Workshop without a note. Swipe left to cancel a stoppable assignment or reply, or deny a pending teammate approval. The label under the card shows the action. Short drags and unavailable directions snap back. Swipes also work on the last card. The next assignment is ready while the request sends. If it fails, tap the failed count to return to that card and retry. VoiceOver offers the available actions on the card.

Tap **Hand off to Workshop** on an assignment card to send it immediately without a note. Touch and hold the same button to add an optional note, then choose **Send to Workshop** or **Not now**. VoiceOver offers **Hand off with a note** in the Actions rotor.

**Work → Needs attention** opens interrupted replies and blocked tasks in their chats. Use **Retry reply** or **Resume task** on the failure, with your current draft still in the composer.

Tap **+** on a task’s activity line to redirect that task. Chat keeps your separate message draft. The activity line shows when Wolfpack saves the instruction and when the worker picks it up. If the server response drops, **Check delivery** looks for a receipt without sending a second instruction.

Press and hold a chat message to **Send to agent** with a note. Wolfpack takes you to the recipient’s conversation and keeps a reference to the original. Tap the excerpt to return to its source.

In **Pack Home → Babysitting**, open a PR to see its **Merge when ready** status and target branch. Tap **Required checks** to see which checks are outstanding on the current revision. Use **Check now** to request a fresh GitHub observation.

Operators and admins can choose **Enable merge when ready** on a managed PR and confirm the target branch and commit. For a draft PR, this also asks Babysitter to mark it ready for review. **Turn off auto-merge** leaves the watch running.

Use **Pause watch** to suspend checks and turn off Merge when ready for that PR. The watch stays under **All**. **Resume watch** starts checking again with Merge when ready off.

## Tests

```sh
cd ios/WolfpackKit && swift test
```

`LiveServerTests` runs against a real wolfpackd when `WOLFPACK_LIVE_URL` and `WOLFPACK_LIVE_CODE` are set: it pairs, reads Packs and a snapshot, checks `unchanged`, sends a message and waits for the Pack's `changed` event.

## Chat refresh and battery use

When a Pack change arrives during a refresh, the app checks whether the response already includes that revision. Reconnecting and unversioned changes still request a fresh view. The protected chat preview is saved when its contents change. Assignment counts and colors update when the order, status or failure state changes.

External conversations use the signed-in admin event stream. A new server sends a signal without message content when the guest log updates. The app reloads on entry and reconnect. If the server lacks this support, a read fails or heartbeats stop, the visible screen falls back to checking every two seconds.

The signed-in workspace reuses chat photos in memory. It retains up to 12 MiB of originals and 8 MiB of thumbnails across chats within the current Pack. Removing access or signing out clears affected entries. Memory warnings release unused entries. Opening a photo still uses the original bytes.

Run the Swift package tests for the cache and assignment header from `WolfpackUI/` with `xcodebuild -scheme WolfpackUI -destination 'platform=iOS Simulator,name=iPhone 16 Pro' test`. Use a physical iPhone for energy measurements.

## iPhone push notifications

Open **Settings → Notifications → iPhone push notifications** and allow alerts in the iPhone prompt. Push uses the paired server while Wolfpack is in the background. New reports also alert the owner's registered phone while Wolfpack is open. Alerts show a generic message, and tapping one opens the receiving chat after the app unlocks. **Agent message banners** controls the separate in-app banners.

If the connection drops while opening an alert, Wolfpack keeps the current chat available and retries the original message. Tap **Cancel** to stay where you are. An alert for your current chat brings its message into view even if the reply reader or search is open. Your draft and search text are preserved.

For developer push builds, enable Push Notifications and Communication Notifications on `dev.wolfpck.app` in Apple Developer and refresh its provisioning profile. Sign the bundled `dev.wolfpck.app.notifications` service extension with the same team and its own matching profile; it does not request the communication or APNs entitlement. After `xcodegen generate`, build with `WOLFPACK_APP_ENTITLEMENTS=App/WolfpackPush.entitlements WOLFPACK_PUSH_ENVIRONMENT=development` and use the refreshed profile. The Share extension keeps its own entitlements. Distribution uses a production APNs profile with `WOLFPACK_PUSH_ENVIRONMENT=production`. The ordinary build still signs with the passkey entitlement when push provisioning is unavailable. See [server setup](../docs/Server.md#iphone-push-notifications).

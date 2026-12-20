# Verifying native macOS notification banners

This covers the system banners in #1039, not the in-app Pack Notifications feed.

## Current platform boundary

[`desktop/notifications.cjs`](../desktop/notifications.cjs) renders the exact event sender's portrait, including glasses, pattern and color. The macOS native bridge prepares an incoming communication notification with the rendered avatar and the wolf’s name. The reply preview stays in the original notification content, and Pack context remains in the content subtitle. The donation finishes before Electron submits the notification. Electron still owns the original notification identifier, group and click routing. macOS draws the avatar in the leading identity slot with its small app badge. The notification never sends the portrait as an attachment.

The leading avatar requires the Communication Notifications entitlement and a matching Apple Mac provisioning profile. Supply `WOLFPACK_MAC_PROVISION_PROFILE` and `WOLFPACK_MAC_SIGN_IDENTITY` when packaging a signed app. The normal provisioned package uses the canonical `app.wolfpck.wolfpack` bundle identifier. A provisioned development host uses `local.wolfpack.desktop.dev` and needs its own matching profile. Ad-hoc and unprovisioned builds remain launchable and use ordinary notifications without a sender attachment.

On macOS 27.2.1, the legacy development notification identity retained the default app icon even with a newly provisioned signature. Installing and authorizing the fresh canonical identity allowed the system to present the actual sender avatar. Verify the signed installed application, including its identity and permission, rather than assuming an accepted intent implies visible avatar.

## Native acceptance pass

Use a built, signed Wolfpack app and a disposable profile on a logged-in Mac. In System Settings, allow banners for that build. Record the app revision, macOS version, and banner style. Generate one notice at a time with the target chat not selected; capture the actual transient banner before interacting with it.

| Case | What to check on the banner | What to check after clicking |
| --- | --- | --- |
| Wolf A (a Dibs-like reply) | Wolf A immediately left of the title/body; no Wolf or duplicate identity art to the right | Opens Wolf A's intended Pack and conversation; existing actions still work |
| Wolf B (visually distinct) | Wolf B in the same leading slot; no Wolf or duplicate identity art to the right | Opens Wolf B's intended Pack and conversation; existing actions still work |
| No Wolf sender (for example, **Send test**) | Generic Wolfpack mark and no Wolf portrait | Keeps the normal click behavior, without navigating to a Wolf's chat |

[`scripts/desktop-notification-proof.ts --native`](../scripts/desktop-notification-proof.ts) generates those kinds of notices and checks Notification Center delivery. `Notification.getHistory()` does not expose banner images or placement. The script's synthetic click events exercise routing code, not clicks on a system banner. Neither those checks nor a renderer screenshot can substitute for the three native cases above. Do not query Electron notification history before testing a live click: creating restored objects can detach the original in-memory click handler. See #199 and #987 for earlier proof and its limits.

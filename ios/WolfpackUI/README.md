# WolfpackUI

The native app imports this local Swift package. Pass your active Pack, member and timeline into `WolfpackChat`, and wire its actions to the app’s existing model. Use `WolfpackConnection` for native sign-in and pairing, and `WolfpackPackPicker` for the Pack and appearance sheet. The views own rendering and transient UI state. Session, Face ID, Keychain, Pack data and sending belong to the app and WolfpackKit.

The generated palette and wolf silhouette come from `ui/appearance.ts`, `ui/style.css` and `ui/wolf-shape.ts`. After changing one of those files, run `node scripts/sync-ios-appearance.ts` from the repository root. Use `--check` to verify parity.

Instrument Sans is the Latin variable font already used by the desktop. The native resource is the same font decoded from the lockfile’s `@fontsource-variable/instrument-sans` WOFF2 using fontTools with its WOFF extra. Its original Open Font License accompanies the resource.

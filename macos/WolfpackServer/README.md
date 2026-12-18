# Wolfpack Server menu bar app

The wolf in the macOS menu bar belongs to the server, not the desktop app. It shows whether wolfpackd is running and controls it:

- status: running or not, the server's commit, its Packs, the public URL;
- **Open Wolfpack** opens the desktop app (`~/Applications/Wolfpack Dev.app`, else `/Applications/Wolfpack.app`);
- **Open Server Console** (localhost, signed in with the control token);
- **Pair a Device…** makes a one-time operator code and copies it;
- **Remote Access** and **Lockdown** toggles (`/v1/access`);
- **Show Server Logs** and **Restart Server…** (`launchctl kickstart -k gui/<uid>/com.wolfpack.wolfpackd`);
- **Open at Login**.

It finds the server through the launchd job: the `--root` argument in `~/Library/LaunchAgents/com.wolfpack.wolfpackd.plist`, then `WOLFPACK_ROOT`, then `~/.wolfpack/server-root`. It reads `server/server.json` and `server/control.token` there and talks to wolfpackd on loopback only. It polls every 5 seconds; the icon fades when the server doesn't answer. Quitting the menu leaves the server running.

## Build

```sh
cd macos/WolfpackServer
xcodegen generate
xcodebuild -project WolfpackServer.xcodeproj -scheme WolfpackServer -configuration Release -allowProvisioningUpdates build
```

Copy `Wolfpack Server.app` to `~/Applications` and open it.

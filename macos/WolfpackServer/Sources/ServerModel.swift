import AppKit
import Foundation
import ServiceManagement

/// Where the server keeps its state. The launchd job is the source of truth: its `--root` argument names the profile.
struct ServerLocation {
    static let label = "com.wolfpack.wolfpackd"
    let root: URL

    static func discover() -> ServerLocation {
        if let env = ProcessInfo.processInfo.environment["WOLFPACK_ROOT"] { return ServerLocation(root: URL(fileURLWithPath: env)) }
        let plist = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist")
        if let data = try? Data(contentsOf: plist),
           let job = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
           let args = job["ProgramArguments"] as? [String],
           let i = args.firstIndex(of: "--root"), i + 1 < args.count {
            return ServerLocation(root: URL(fileURLWithPath: args[i + 1]))
        }
        return ServerLocation(root: FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".wolfpack/server-root"))
    }

    var serverDir: URL { root.appendingPathComponent("server") }
    var token: String? { try? String(contentsOf: serverDir.appendingPathComponent("control.token"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines) }
    var info: [String: Any]? {
        guard let data = try? Data(contentsOf: serverDir.appendingPathComponent("server.json")) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
    var port: Int? { info?["port"] as? Int }
    var log: URL { serverDir.appendingPathComponent("wolfpackd.stderr.log") }
}

struct ServerStatus: Equatable {
    var running = false
    var commit: String?
    var packs: [String] = []
    var remote = false
    var lockdown = false
    var publicUrl: String?
}

@MainActor
@Observable
final class ServerModel {
    let location = ServerLocation.discover()
    private(set) var status = ServerStatus()
    var notice: String?
    private var timer: Timer?

    init() {
        Task { await refresh() }
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in Task { @MainActor in await self.refresh() } }
    }

    var summary: String {
        guard status.running else { return "Server not responding" }
        var parts = ["Server running"]
        if let commit = status.commit { parts.append(commit) }
        parts.append(status.packs.count == 1 ? "1 Pack" : "\(status.packs.count) Packs")
        return parts.joined(separator: " · ")
    }

    func refresh() async {
        var next = ServerStatus()
        next.commit = location.info?["commit"] as? String
        next.publicUrl = location.info?["publicUrl"] as? String
        if let packs = try? await call("POST", "/v1/command", ["action": "packs", "args": [String: Any]()]),
           let list = packs["result"] as? [[String: Any]] {
            next.running = true
            next.packs = list.compactMap { $0["name"] as? String }
        }
        if next.running, let access = try? await call("GET", "/v1/access") {
            next.remote = access["remote"] as? Bool ?? false
            next.lockdown = access["lockdown"] as? Bool ?? false
        }
        status = next
    }

    func setAccess(_ key: String, _ on: Bool) async {
        do {
            _ = try await call("POST", "/v1/access", [key: on])
            await refresh()
        } catch { notice = "Could not change \(key): \(error.localizedDescription)" }
    }

    /// Makes a one-time operator code and copies it, for pairing a phone or another client.
    func pairDevice() async {
        do {
            let result = try await call("POST", "/v1/pairing-codes", ["role": "operator"])
            guard let code = result["code"] as? String else { throw URLError(.cannotParseResponse) }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
            alert("Pairing code \(code)", "Copied to the clipboard. Enter it in the app under “Pair with a one-time code”. It works once, for 10 minutes, and signs the device in as operator.")
        } catch { alert("No pairing code", error.localizedDescription) }
    }

    func openDesktop() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let candidates = [home.appendingPathComponent("Applications/Wolfpack Dev.app"), URL(fileURLWithPath: "/Applications/Wolfpack.app")]
        guard let app = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
            return alert("Wolfpack isn’t installed", "Install the desktop app in Applications.")
        }
        NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration())
    }

    func openConsole() {
        guard let port = location.port, let token = location.token,
              let url = URL(string: "http://localhost:\(port)/console/#token=\(token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? token)") else {
            return alert("Console unavailable", "The server hasn’t written its address yet.")
        }
        NSWorkspace.shared.open(url)
    }

    func showLogs() {
        NSWorkspace.shared.open([location.log], withApplicationAt: URL(fileURLWithPath: "/System/Applications/Utilities/Console.app"), configuration: NSWorkspace.OpenConfiguration())
    }

    /// launchd restarts the job in place; agents resume from SQLite.
    func restartServer() {
        let confirm = NSAlert()
        confirm.messageText = "Restart the Wolfpack server?"
        confirm.informativeText = "Running agent turns are interrupted and resume after the restart. Connected apps reconnect on their own."
        confirm.addButton(withTitle: "Restart")
        confirm.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        guard confirm.runModal() == .alertFirstButtonReturn else { return }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = ["kickstart", "-k", "gui/\(getuid())/\(ServerLocation.label)"]
        try? task.run()
        task.waitUntilExit()
        status.running = false
        Task {
            try? await Task.sleep(for: .seconds(3))
            await refresh()
        }
    }

    var opensAtLogin: Bool {
        get { SMAppService.mainApp.status == .enabled }
        set {
            do { newValue ? try SMAppService.mainApp.register() : try SMAppService.mainApp.unregister() }
            catch { notice = "Login item: \(error.localizedDescription)" }
        }
    }

    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> [String: Any] {
        guard let port = location.port, let token = location.token,
              let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { throw URLError(.cannotConnectToHost) }
        var request = URLRequest(url: url, timeoutInterval: 4)
        request.httpMethod = method
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (response as? HTTPURLResponse)?.statusCode ?? 0 < 300 else {
            throw NSError(domain: "wolfpackd", code: 0, userInfo: [NSLocalizedDescriptionKey: json["error"] as? String ?? "The server refused the request."])
        }
        return json
    }

    private func alert(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = text
        NSApp.activate(ignoringOtherApps: true)
        a.runModal()
    }
}

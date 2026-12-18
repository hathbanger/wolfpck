import AppKit
import SwiftUI

@main
struct WolfpackServerApp: App {
    @State private var server = ServerModel()

    var body: some Scene {
        MenuBarExtra {
            ServerMenu(server: server)
        } label: {
            Image(nsImage: Self.icon(running: server.status.running))
        }
        .menuBarExtraStyle(.menu)
    }

    static func icon(running: Bool) -> NSImage {
        let image = NSImage(named: "wolfpackTrayTemplate") ?? NSImage(systemSymbolName: "pawprint.fill", accessibilityDescription: "Wolfpack")!
        image.isTemplate = true
        image.accessibilityDescription = running ? "Wolfpack server running" : "Wolfpack server not responding"
        guard !running, let faded = image.copy() as? NSImage else { return image }
        faded.lockFocus()
        NSColor.black.withAlphaComponent(0.6).set()
        NSRect(origin: .zero, size: faded.size).fill(using: .destinationOut)
        faded.unlockFocus()
        faded.isTemplate = true
        return faded
    }
}

struct ServerMenu: View {
    @Bindable var server: ServerModel

    var body: some View {
        Text(server.summary)
        if server.status.running {
            Text(server.status.packs.joined(separator: ", "))
            if let url = server.status.publicUrl { Text("Public: \(url)") }
        }
        Divider()
        Button("Open Wolfpack") { server.openDesktop() }.keyboardShortcut("o")
        Button("Open Server Console") { server.openConsole() }.disabled(!server.status.running)
        Button("Pair a Device…") { Task { await server.pairDevice() } }.disabled(!server.status.running)
        Divider()
        Toggle("Remote Access", isOn: Binding(get: { server.status.remote }, set: { on in Task { await server.setAccess("remote", on) } }))
            .disabled(!server.status.running)
        Toggle("Lockdown", isOn: Binding(get: { server.status.lockdown }, set: { on in Task { await server.setAccess("lockdown", on) } }))
            .disabled(!server.status.running)
        Divider()
        Button("Show Server Logs") { server.showLogs() }
        Button("Restart Server…") { server.restartServer() }
        Toggle("Open at Login", isOn: $server.opensAtLogin)
        if let notice = server.notice { Divider(); Text(notice) }
        Divider()
        Button("Quit Menu") { NSApp.terminate(nil) }.keyboardShortcut("q")
    }
}

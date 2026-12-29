import SwiftUI
import WolfpackKit
import WolfpackUI

/// The Workshop inbox count comes from the same server projection as the desktop badge.
struct WorkshopUpdatesRow: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let active: Bool

    @State private var pack: String?
    @State private var unread = 0
    @State private var writing = false
    @State private var key: String?
    @State private var failed = false
    @State private var generation = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if pack != nil && (unread > 0 || writing || failed) {
                Button(action: start) {
                    Label(writing ? "Marking Workshop updates read…" : "Mark \(unread) Workshop updates read",
                          systemImage: "hammer")
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .disabled(writing || !active)
                .accessibilityIdentifier("workshop-mark-updates-read")
                if failed {
                    Text("Couldn’t confirm the updates were marked read. Try again.")
                        .font(.footnote)
                        .foregroundStyle(palette.quiet)
                }
            }
        }
        .task(id: active) {
            guard active else { return }
            while !Task.isCancelled {
                await reload()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
    }

    private func start() {
        guard let pack, active, !writing else { return }
        let request = key ?? UUID().uuidString.lowercased()
        key = request
        generation = UUID()
        writing = true
        failed = false
        Task { await markRead(pack: pack, key: request) }
    }

    private func reload() async {
        let read = generation
        guard !writing, let info = try? await client.command("workshopInfo", ["includeUnread": .bool(true)]),
              !Task.isCancelled, !writing, generation == read else { return }
        let next = info["id"]?.string
        if pack != next {
            key = nil
            failed = false
        }
        pack = next
        unread = info["unread"]?.number.flatMap { Int(exactly: $0) } ?? 0
        if unread == 0 {
            failed = false
            key = nil
        }
    }

    private func markRead(pack: String, key: String) async {
        defer { writing = false }
        do {
            let reply = try await client.command("workshopAct", [
                "pack": .string(pack), "key": .string(key), "act": .object(["do": .string("markUpdatesRead")]),
            ])
            guard let count = reply["unread"]?.number.flatMap({ Int(exactly: $0) }) else {
                failed = true
                return
            }
            unread = count
            self.key = nil
        } catch {
            failed = true
        }
    }
}

import SwiftUI
import WolfpackKit
import WolfpackUI

struct CouncilWatchLinksView: View {
    let pack: String
    let thread: String
    let title: String
    let client: WolfpackClient
    let style: CouncilStyle
    let connected: Bool
    let canCreate: Bool
    let canRevoke: Bool
    let signedOut: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var days = 7
    @State private var links: [CouncilWatchLink]?
    @State private var created: CouncilWatchLink?
    @State private var loading = false
    @State private var busy = false
    @State private var confirmsCreation = false
    @State private var confirmsRevocation = false
    @State private var revokeID: String?
    @State private var listError: String?
    @State private var actionMessage: String?

    private var canChange: Bool { connected && links != nil && listError == nil && !loading && !busy }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                style.back("Back to Council") { dismiss() }.disabled(busy)
                style.heading("Watch links", size: 23)
                style.caption(title)
                style.caption("Anyone with a link can follow this Council’s sessions in a browser with read-only access.")
                if let url = created?.url {
                    ShareLink(item: url) { Label("Share new watch link", systemImage: "square.and.arrow.up") }
                    style.caption("Save this link now. The address is not shown again after you leave.")
                } else if canCreate {
                    Picker("Link expires in", selection: $days) {
                        Text("1 day").tag(1)
                        Text("7 days").tag(7)
                        Text("30 days").tag(30)
                    }
                    .pickerStyle(.menu)
                    .disabled(!canChange)
                    style.action("Create watch link", symbol: "link.badge.plus") { confirmsCreation = true }
                        .disabled(!canChange)
                        .accessibilityIdentifier("create-council-watch")
                }
                if !connected { style.caption("Reconnecting to the Pack…") }
                if let actionMessage { style.caption(actionMessage) }
                style.heading("Active links", size: 17)
                if let links {
                    if links.isEmpty { style.caption("No active watch links.") }
                    ForEach(links) { link in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(link.createdAt.formatted(date: .abbreviated, time: .shortened))
                            if let expiry = link.expiresAt {
                                style.caption("Expires " + expiry.formatted(date: .abbreviated, time: .shortened))
                            } else {
                                style.caption("No expiry")
                            }
                            if canRevoke {
                                Button("Revoke watch link", role: .destructive) {
                                    revokeID = link.id
                                    confirmsRevocation = true
                                }
                                .frame(minHeight: 44)
                                .disabled(!canChange)
                            }
                        }
                    }
                }
                if loading { WolfpackLoadingLine("Loading watch links", palette: style.palette) }
                if let listError {
                    style.caption(listError)
                    style.action("Reload links", symbol: "arrow.clockwise") { Task { await loadLinks() } }
                        .disabled(!connected || loading || busy)
                }
            }
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(16)
        }
        .background(style.palette.canvas)
        .foregroundStyle(style.palette.ink)
        .tint(style.palette.accent)
        .interactiveDismissDisabled(busy)
        .task(id: connected) { await loadLinks() }
        .refreshable { if !busy { await loadLinks() } }
        .confirmationDialog("Create a public watch link?", isPresented: $confirmsCreation, titleVisibility: .visible) {
            Button("Create link") { createLink() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Anyone with the link can read the Council’s public watch page. It expires in \(days) \(days == 1 ? "day" : "days").")
        }
        .confirmationDialog("Revoke this watch link?", isPresented: $confirmsRevocation, titleVisibility: .visible) {
            Button("Revoke link", role: .destructive) {
                if let revokeID { revokeLink(revokeID) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("People who have this link will no longer be able to open the watch page.")
        }
    }

    private func loadLinks() async {
        guard connected, !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let current = try await client.councilWatchLinks(pack: pack, thread: thread)
            guard !Task.isCancelled else { return }
            links = current
            if let created, !current.contains(where: { $0.id == created.id }) { self.created = nil }
            listError = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            if !Task.isCancelled { listError = "Couldn’t load the active links." }
        }
    }

    private func createLink() {
        guard canChange, canCreate else { return }
        let expiry = days
        change(unconfirmed: "Couldn’t confirm creation. Check Active links before creating another.") {
            created = try await client.createCouncilWatchLink(pack: pack, thread: thread, days: expiry)
        }
    }

    private func revokeLink(_ id: String) {
        guard canChange, canRevoke, links?.contains(where: { $0.id == id }) == true else { return }
        change(unconfirmed: "Couldn’t confirm revocation. Check Active links before retrying.") {
            if try await client.revokeCouncilWatchLink(pack: pack, id: id) {
                if created?.id == id { created = nil }
                actionMessage = "Watch link revoked."
            } else {
                actionMessage = "This link may already be inactive. Check Active links."
            }
        }
    }

    private func change(unconfirmed: String, perform: @escaping @MainActor () async throws -> Void) {
        busy = true
        actionMessage = nil
        Task {
            defer { busy = false }
            do { try await perform() }
            catch WolfpackError.signedOut { await signedOut(); return }
            catch { actionMessage = unconfirmed }
            await loadLinks()
        }
    }
}

import SwiftUI
import WolfpackKit
import WolfpackUI

/// The owner's live activity feed. Each visible row takes you to the
/// conversation that produced it; the decision queue stays at the top.
struct CommandCenterHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let admin: Bool
    let openChat: (CommandCenterHome.Target) async throws -> Void
    let signedOut: () async -> Void
    let visible: Bool
    @Binding var peoplePending: Int?

    @State private var data: CommandCenterHome?
    @State private var error: String?
    @State private var checkedAt: Date?
    @State private var showingDeck = false
    @State private var deckDestination: CommandCenterHome.Target?
    @State private var opening: Task<Void, Never>?
    @Environment(\.scenePhase) private var scene

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                status
                if let data {
                    deckBanner(data.deck)
                    sectionTitle("Working now")
                    if data.work.isEmpty { empty("No work running or queued.") }
                    else {
                        VStack(spacing: 0) {
                            ForEach(data.work, id: \.scopedID) { row in
                                workRow(row)
                                if row.scopedID != data.work.last?.scopedID { divider }
                            }
                        }
                    }
                    if let verified = data.verifiedOutcomes, !verified.isEmpty {
                        sectionTitle("Verified outcomes")
                        VStack(spacing: 0) {
                            ForEach(verified) { row in
                                verifiedOutcomeRow(row)
                                if row.id != verified.last?.id { divider }
                            }
                        }
                    }
                    sectionTitle("Recent routines")
                    if data.outcomes.isEmpty {
                        empty("No recent routine outcomes.")
                    } else {
                        VStack(spacing: 0) {
                            ForEach(data.outcomes) { row in
                                outcomeRow(row, packName: data.packs.first { $0.id == row.pack }?.name)
                                if row.id != data.outcomes.last?.id { divider }
                            }
                        }
                    }
                } else if error == nil {
                    WolfpackLoadingLine("Loading activity", palette: palette)
                        .padding(.vertical, 30)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .refreshable { await reload() }
        .accessibilityIdentifier("mobile-activity-feed")
        .task(id: scene == .active && visible) {
            guard scene == .active, visible else { return }
            while !Task.isCancelled {
                if !showingDeck { await reload() }
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .onChange(of: visible) { _, isVisible in
            if !isVisible { opening?.cancel(); opening = nil }
        }
        .onDisappear { opening?.cancel() }
        .sheet(isPresented: $showingDeck, onDismiss: {
            if let target = deckDestination {
                deckDestination = nil
                beginOpening(target)
            } else {
                Task { await reload() }
            }
        }) {
            if let data {
                ClearTheDeckView(client: client, deck: data.deck, members: [], palette: palette,
                                 openChat: { pack, thread in
                    deckDestination = .init(pack: pack, thread: thread)
                    showingDeck = false
                }, signedOut: signedOut, close: { showingDeck = false })
                .presentationBackground(palette.canvas)
                .presentationDragIndicator(.visible)
            }
        }
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error {
                HStack(spacing: 12) {
                    Text(error).font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                    Spacer(minLength: 0)
                    Button("Retry") { Task { await reload() } }
                        .foregroundStyle(palette.accent)
                }
            } else if let checkedAt {
                Label("Updated " + checkedAt.formatted(.dateTime.hour().minute()), systemImage: "clock")
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
            }
            if opening != nil {
                HStack {
                    WolfpackLoadingLine("Opening conversation", palette: palette)
                    Spacer()
                    Button("Cancel") { opening?.cancel(); opening = nil }
                        .frame(minHeight: 44)
                        .foregroundStyle(palette.accent)
                }
            }
        }
    }

    @ViewBuilder private func deckBanner(_ deck: PackDeck) -> some View {
        if !deck.needsOwner.isEmpty {
            ClearTheDeckBanner(deck: deck, palette: palette) { showingDeck = true }
        } else {
            Button { showingDeck = true } label: {
                Label("Clear the deck · You’re caught up", systemImage: "rectangle.stack.badge.person.crop")
                    .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                    .padding(16)
                    .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            }
            .buttonStyle(.plain)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    private func workRow(_ row: CommandCenterHome.Activity) -> some View {
        feedRow(title: row.summary ?? row.title, detail: row.packName + " · " + row.agent,
                state: row.state == "queued" ? "Queued" : "Working", icon: row.state == "queued" ? "clock" : "waveform.path",
                date: row.at > 0 ? row.date : nil, target: row.target)
            .accessibilityIdentifier("active-work-item-" + row.id)
    }

    private func outcomeRow(_ row: CommandCenterHome.Outcome, packName: String?) -> some View {
        let title = row.name.range(of: "^[a-z0-9]+(?:[-_][a-z0-9]+)+$", options: .regularExpression) == nil
            ? row.name
            : row.name.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ").capitalized
        return feedRow(title: title, detail: [packName, row.summary].compactMap { $0 }.joined(separator: " · "),
                state: row.state.replacingOccurrences(of: "_", with: " ").capitalized,
                icon: ["failed", "blocked", "attention", "cancelled"].contains(row.state) ? "exclamationmark.circle" : "checkmark.circle",
                date: Date(timeIntervalSince1970: row.at / 1000), target: row.target)
            .accessibilityIdentifier("activity-outcome-" + row.id)
    }

    private func color(for pack: String) -> String? {
        data?.packs.first { $0.id == pack }?.colorTheme
    }

    private func verifiedOutcomeRow(_ row: CommandCenterHome.VerifiedOutcome) -> some View {
        Link(destination: row.url) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 21))
                    .foregroundStyle(palette.packAccent(color(for: row.pack)))
                    .frame(width: 42, height: 42)
                    .background(palette.packAvatar(color(for: row.pack)), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 5) {
                    Text(row.title).font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    Text(row.packName + " · " + row.reporter)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                    Text((row.kind == "sentry.resolved" ? "Sentry resolved" : "Verified") + " · " + row.date.formatted(.relative(presentation: .named)))
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                        .foregroundStyle(palette.quiet)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "arrow.up.right").font(.caption.weight(.semibold))
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
            .padding(.vertical, 12)
            .frame(minHeight: 66)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("verified-outcome-" + row.id)
    }

    private func feedRow(title: String, detail: String, state: String, icon: String,
                         date: Date?, target: CommandCenterHome.Target) -> some View {
        Button { beginOpening(target) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(palette.packAccent(color(for: target.pack)))
                    .frame(width: 42, height: 42)
                    .background(palette.packAvatar(color(for: target.pack)), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 5) {
                    Text(title).font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                        .foregroundStyle(palette.ink)
                    if !detail.isEmpty {
                        Text(detail).font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                    }
                    Text(date.map { state + " · " + $0.formatted(.relative(presentation: .named)) } ?? state)
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                        .foregroundStyle(palette.quiet)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
                    .padding(.top, 6)
            }
            .padding(.vertical, 12)
            .frame(minHeight: 66)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(opening != nil)
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 54).accessibilityHidden(true)
    }

    private func empty(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
    }

    private func reload() async {
        do {
            let loaded = try await client.commandCenterHome(admin: admin, activityFeed: true)
            guard !Task.isCancelled else { return }
            data = loaded
            checkedAt = Date()
            if admin { peoplePending = loaded.peoplePending }
            error = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { self.error = "Couldn’t refresh activity." }
        }
    }

    private func beginOpening(_ target: CommandCenterHome.Target) {
        guard opening == nil else { return }
        opening = Task {
            defer { if !Task.isCancelled { opening = nil } }
            do { try await openChat(target) }
            catch WolfpackError.signedOut { if !Task.isCancelled { await signedOut() } }
            catch { if !Task.isCancelled { self.error = "Couldn’t open this conversation. Try again." } }
        }
    }
}

import SwiftUI
import WolfpackKit
import WolfpackUI

/// One Pack, live. Each section reads on its own, so a slow or failing one never blanks the page.
struct PackPageView: View {
    let pack: WolfpackKit.Pack
    let client: WolfpackClient
    let snapshot: PackSnapshot?
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let offline: Bool
    let paused: Bool
    let chooseIcon: (() -> Void)?
    let open: (PackHomeView.Page) -> Void
    let openWolf: (String) -> Void
    let openLibrarian: () -> Void
    let openExternalConversations: (() -> Void)?
    let signedOut: () async -> Void
    let refreshPack: () async -> Void

    enum Source: String, CaseIterable {
        case babysitting, issues, network, routines, runbooks, external
        var interval: Int {
            switch self {
            case .network: 15
            case .babysitting: 30
            case .routines, .external: 60
            case .issues, .runbooks: 120
            }
        }
    }

    @State private var loads: [Source: PackPage.Load] = [:]
    @State private var updated: Date?
    @State private var asks: [MobileWork.Decision]?
    @State private var refresh = 0
    @Environment(\.scenePhase) private var scene
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let pulse = snapshot.map { Pulse($0, members: members) }
        ScrollView {
            VStack(spacing: 12) {
                hero(pulse)
                needsYou(pulse)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top),
                                         count: textSize.isAccessibilitySize ? 1 : 2), spacing: 12) {
                    tile("Team", "person.2", local(pulse?.team)) { open(.team) }
                    tile("Pack work", "hammer", local(pulse?.work)) { open(.work) }
                    tile("Inbox", "tray", local(pulse?.inbox)) { open(.inbox) }
                    tile("Babysitting", "scope", load(.babysitting)) { open(.babysitting) }
                    tile("Issues", "smallcircle.filled.circle", load(.issues)) { open(.issues) }
                    tile("Network", "point.topleft.down.to.point.bottomright.curvepath", load(.network)) { open(.network) }
                    tile("Routines", "clock.arrow.circlepath", load(.routines)) { open(.routines) }
                    tile("Runbooks", "book.closed", load(.runbooks)) { open(.runbooks) }
                    tile("Councils", "building.columns", local(pulse?.councils)) { open(.councils) }
                    if let openExternalConversations {
                        tile("External conversations", "bubble.left.and.bubble.right", load(.external),
                             action: openExternalConversations)
                    }
                }
                librarian
            }
            .padding(16)
            .frame(maxWidth: 552)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await refreshPack(); refresh += 1 }
        .task(id: scene == .active ? refresh : -1) {
            guard scene == .active else { return }
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await followAsks() }
                for source in Source.allCases where source != .external || openExternalConversations != nil {
                    group.addTask { await follow(source) }
                }
            }
        }
        .onChange(of: snapshot?.rev, initial: true) { if snapshot != nil && !offline { updated = Date() } }
    }

    // MARK: Hero

    private var iconBadge: some View {
        PackHeaderIcon(url: PackHome.iconURL(icon: pack.icon, server: client.config.api), size: 44)
            .frame(width: 84, height: 84)
            .background(palette.surface, in: Circle())
            .overlay { Circle().strokeBorder(palette.packAccent(pack.colorTheme), lineWidth: 2) }
    }

    private func hero(_ pulse: Pulse?) -> some View {
        let color = pack.colorTheme ?? "neutral"
        return VStack(spacing: 10) {
            if let chooseIcon {
                Button(action: chooseIcon) {
                    iconBadge.overlay(alignment: .bottomTrailing) {
                        Image(systemName: "pencil.circle.fill").font(.system(size: 24))
                            .foregroundStyle(palette.accent).background(palette.surface, in: Circle())
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Change Pack icon")
                .accessibilityIdentifier("pack-page-icon")
            } else { iconBadge.accessibilityHidden(true) }
            Text(pack.name)
                .font(WolfpackType.font(28, relativeTo: .title, weight: .semibold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            if let pulse {
                Text(PackPage.headline(working: pulse.working.map(\.name), needsYou: needTitles(pulse).count,
                                       queued: pulse.queued, paused: paused))
                    .font(WolfpackType.font(16, relativeTo: .body, weight: .medium))
                    .multilineTextAlignment(.center)
                    .contentTransition(.opacity)
                if let title = pulse.latest { Text(title).font(.footnote).foregroundStyle(palette.quiet).lineLimit(2) }
                freshness
                wolves(pulse)
            } else {
                WolfpackLoadingLine("Checking on the pack", palette: palette)
            }
        }
        .padding(.vertical, 18)
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity)
        .background(color == "neutral" ? palette.ink.opacity(0.07) : palette.packAvatar(color),
                    in: RoundedRectangle(cornerRadius: 24))
        .animation(reduceMotion ? nil : .spring(duration: 0.5), value: pulse?.working.map(\.id))
    }

    private var freshness: some View {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
            let age = updated.map { "updated \(WolfpackDate.label($0, inSentence: true))" }
            Text(offline ? "Offline · " + (age ?? "showing saved data") : "Live" + (age.map { " · " + $0 } ?? ""))
                .font(.caption)
                .foregroundStyle(palette.quiet)
        }
    }

    private func wolves(_ pulse: Pulse) -> some View {
        let busy: Set<String> = Set(pulse.working.map(\.id))
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 8) {
                ForEach(members) { (wolf: WolfpackMember) in
                    wolfButton(wolf, working: busy.contains(wolf.id), waiting: pulse.waiting.contains(wolf.id))
                }
            }
            .padding(.top, 6)
        }
    }

    private func wolfButton(_ wolf: WolfpackMember, working: Bool, waiting: Bool) -> some View {
        let state: String = waiting ? "waiting" : working ? "working" : "resting"
        let lit: Bool = waiting || working
        let ring: Color = lit ? palette.accent : palette.line
        let stateColor: Color = waiting ? palette.accent : palette.quiet
        let bobbing: [Bool] = working && !offline && !reduceMotion ? [false, true] : [false]
        return Button { openWolf(wolf.id) } label: {
            VStack(spacing: 4) {
                WolfpackFace(color: wolf.color, glasses: wolf.glasses)
                    .frame(width: 46, height: 46)
                    .background(palette.surface, in: Circle())
                    .overlay { Circle().strokeBorder(ring, lineWidth: lit ? 2 : 1) }
                    .phaseAnimator(bobbing) { face, up in
                        face.offset(y: up ? -5 : 0)
                    } animation: { _ in .easeInOut(duration: 0.7) }
                Text(wolf.name).font(.caption).lineLimit(1)
                Text(state).font(.caption2).foregroundStyle(stateColor)
            }
            .frame(minWidth: 62)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(wolf.name + ", " + state)
    }

    // MARK: Sections

    @ViewBuilder private func needsYou(_ pulse: Pulse?) -> some View {
        let titles = needTitles(pulse)
        if !titles.isEmpty {
            // Stopped assignments are not in the Inbox; Pack work lists them.
            Button { open(titles.count > (pulse?.needs.count ?? 0) ? .work : .inbox) } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(titles.count == 1 ? "Needs you" : "Needs you · \(titles.count)")
                        .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                        .foregroundStyle(palette.accent)
                    ForEach(Array(titles.prefix(3).enumerated()), id: \.offset) { _, title in
                        Text(title).font(.subheadline).lineLimit(2).multilineTextAlignment(.leading)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
                .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.accent, lineWidth: 2) }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pack-page-needs-you")
        }
    }

    private func tile(_ title: String, _ symbol: String, _ load: PackPage.Load, action: @escaping () -> Void) -> some View {
        let attention: Bool = load.reading?.attention == true
        let border: Color = attention ? palette.accent : palette.line
        let identifier: String = "pack-page-" + title.lowercased().replacingOccurrences(of: " ", with: "-")
        return Button(action: action) {
            VStack(alignment: .leading, spacing: 5) {
                Label(title, systemImage: symbol)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .multilineTextAlignment(.leading)
                tileValue(load)
                tileProblem(load)
                Spacer(minLength: 0)
            }
            .padding(12)
            .frame(maxWidth: .infinity, minHeight: 132, alignment: .topLeading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(border) }
            .contentShape(Rectangle())
            .animation(reduceMotion ? nil : .spring(duration: 0.4), value: load.reading)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder private func tileValue(_ load: PackPage.Load) -> some View {
        if let reading = load.reading {
            Text(String(reading.count))
                .font(WolfpackType.font(30, relativeTo: .title, weight: .semibold))
                .monospacedDigit()
                .contentTransition(reduceMotion ? .identity : .numericText())
            Text(reading.caption).font(.caption)
                .foregroundStyle(reading.attention ? palette.accent : palette.quiet)
            ForEach(Array(reading.lines.enumerated()), id: \.offset) { _, line in
                Text(line).font(.caption2).foregroundStyle(palette.quiet)
                    .lineLimit(textSize.isAccessibilitySize ? 4 : 2)
                    .multilineTextAlignment(.leading)
            }
        } else if case .loading = load {
            WolfpackLoadingLine("Loading", palette: palette)
        }
    }

    @ViewBuilder private func tileProblem(_ load: PackPage.Load) -> some View {
        if case .failed(let last, let checked) = load {
            Text(Self.problem(hasValue: last != nil, checked: checked))
                .font(.caption2).foregroundStyle(palette.accent)
        }
    }

    private static func problem(hasValue: Bool, checked: Date?) -> String {
        guard hasValue else { return "Couldn’t load" }
        guard let checked else { return "Couldn’t refresh" }
        return "Couldn’t refresh · as of " + WolfpackDate.label(checked, inSentence: true)
    }

    private var librarian: some View {
        Button(action: openLibrarian) {
            Label("Ask Librarian", systemImage: "books.vertical")
                .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("pack-home-librarian")
    }

    // MARK: Data

    /// Snapshot sections are unknown until a snapshot arrives, and stale while disconnected.
    private func local(_ reading: PackPage.Reading?) -> PackPage.Load {
        guard let reading else { return offline ? .failed(last: nil, checked: nil) : .loading }
        return offline ? .failed(last: reading, checked: updated) : .ready(reading, checked: updated)
    }

    private func load(_ source: Source) -> PackPage.Load { loads[source] ?? .loading }

    private func needTitles(_ pulse: Pulse?) -> [String] {
        asks?.map(\.title) ?? pulse?.needs.map(\.title) ?? []
    }

    /// The same feed the Pack cards read. A failed read keeps the last answer.
    private func followAsks() async {
        while !Task.isCancelled {
            do {
                let home = try await client.commandCenterHome(admin: openExternalConversations != nil,
                                                              activityFeed: true, workFeed: true)
                guard !Task.isCancelled else { return }
                asks = PackPage.asks(home.mobileWork, pack: pack.id)
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
                return
            } catch {}
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }

    private func follow(_ source: Source) async {
        while !Task.isCancelled {
            do {
                let reading = try await read(source)
                guard !Task.isCancelled else { return }
                loads[source] = .ready(reading, checked: Date())
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
                return
            } catch {
                guard !Task.isCancelled else { return }
                loads[source] = load(source).failing()
            }
            do { try await Task.sleep(for: .seconds(source.interval)) } catch { return }
        }
    }

    private func read(_ source: Source) async throws -> PackPage.Reading {
        switch source {
        case .babysitting: return PackPage.babysitting(try await client.pullRequestWatches(pack: pack.id))
        case .network: return PackPage.network(try await client.packNetwork(pack: pack.id))
        case .routines: return PackPage.routines(try await client.packRoutines(pack: pack.id))
        case .runbooks: return PackPage.runbooks(try await client.runbookCatalog(pack: pack.id))
        case .external: return PackPage.external(try await client.externalConversations(pack: pack.id))
        case .issues:
            guard let repository = try await client.issueRepository(pack: pack.id)?.repository else {
                return .init(count: 0, caption: "No repository connected")
            }
            return PackPage.issues(try await client.repositoryIssues(pack: pack.id, repository: repository,
                state: .open, sort: IssueSort.allCases[0], search: ""))
        }
    }
}

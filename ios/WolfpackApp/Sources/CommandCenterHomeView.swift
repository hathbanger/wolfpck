import SwiftUI
import WolfpackKit
import WolfpackUI

/// The owner's live activity feed. Each visible row takes you to the
/// conversation that produced it; the decision queue stays at the top.
struct CommandCenterHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let admin: Bool
    let outbox: AssignmentOutbox
    let visitKey: String
    let projects: [MobileNavigation.Project]
    let selectChat: (ChatOpeningRow, String, CommandCenterHome.Target?) -> Void
    let openingPhase: (ChatOpeningRow) -> ChatOpeningPhase?
    let isOpeningChat: () -> Bool
    let prepareDeck: () -> Bool
    let signedOut: () async -> Void
    let visible: Bool
    @Binding var peoplePending: Int?

    @State private var data: CommandCenterHome?
    @State private var costs: CommandCenterCost?
    @State private var costError: String?
    @State private var costDetails = false
    @State private var error: String?
    @State private var reports: [MobileReport]?
    @State private var reportsChecked: Date?
    @State private var since: [String: Double] = [:]
    @State private var activityDetails = false
    @State private var showingDeck = false
    @State private var deckDestination: CommandCenterHome.Target?
    @Environment(\.scenePhase) private var scene

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                status
                if let data {
                    activityCounts(data)
                    if let feed = data.mobileWork {
                        WorkDecisionDeck(cards: feed.decisions, moving: data.packs.reduce(0) { $0 + $1.running + $1.queued },
                                         client: client, palette: palette, outbox: outbox) { card in
                            selectChat(.activityWork(card.pack + "/" + card.id), card.title, card.target)
                        }
                    } else {
                        deckBanner(data.deck)
                    }
                    if !data.work.isEmpty {
                        WorkShelf(title: "In progress", systemImage: "waveform.path.ecg", rows: data.work, id: \.scopedID, palette: palette) { row, current in
                            workRow(row, row: .activityWork(row.scopedID), active: visible && scene == .active && current)
                        }
                    }
                    if let reports { RecentReportsView(reports: reports, client: client, palette: palette) }
                    finishedSection(data)
                    DisclosureGroup(isExpanded: $activityDetails) {
                        VStack(alignment: .leading, spacing: 10) {
                            if admin { costSection }
                            if data.mobileWork != nil {
                                Button("Clear the deck", action: activateDeck).frame(minHeight: 44)
                            }
                            if !data.outcomes.isEmpty {
                                WorkShelf(title: "Recent routines", systemImage: "clock.arrow.circlepath", rows: data.outcomes, id: \.id, palette: palette) { row, _ in
                                    outcomeRow(row, packName: row.packName)
                                }
                            }
                        }.padding(.top, 8)
                    } label: {
                        WorkSectionHeading("More activity", systemImage: "ellipsis.circle", palette: palette)
                    }
                    .tint(palette.quiet)
                } else if error == nil {
                    WolfpackLoadingLine("Loading work", palette: palette)
                        .padding(.vertical, 30)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 12)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .refreshable {
            await reload(refreshReports: true)
            if admin && activityDetails { await reloadCosts() }
        }
        .task(id: scene == .active && visible && admin && activityDetails) {
            guard scene == .active, visible, admin, activityDetails else { return }
            while !Task.isCancelled {
                await reloadCosts()
                do { try await Task.sleep(for: .seconds(300)) } catch { break }
            }
        }
        .accessibilityIdentifier("mobile-work-feed")
        .task(id: scene == .active && visible) {
            guard scene == .active, visible else { return }
            since = UserDefaults.standard.dictionary(forKey: visitKey) as? [String: Double] ?? [:]
            while !Task.isCancelled {
                if !showingDeck { await reload() }
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .sheet(isPresented: $showingDeck, onDismiss: {
            if let target = deckDestination {
                deckDestination = nil
                selectChat(.activityDeck, "deck conversation", target)
            } else {
                Task { await reload() }
            }
        }) {
            if let data {
                ClearTheDeckView(client: client, deck: data.deck, members: [], projects: projects, palette: palette,
                                 openChat: { pack, thread in
                    deckDestination = .init(pack: pack, thread: thread)
                    showingDeck = false
                }, signedOut: signedOut, close: { showingDeck = false })
                .presentationBackground(palette.canvas)
                .presentationDragIndicator(.visible)
            }
        }
    }

    private func activityCounts(_ data: CommandCenterHome) -> some View {
        let awaiting = data.mobileWork.map { outbox.visibleDecisions($0.decisions).count } ?? data.deck.needsOwner.count
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) { counts(data.packs, awaiting: awaiting) }
            VStack(alignment: .leading, spacing: 6) { counts(data.packs, awaiting: awaiting) }
        }
        .font(WolfpackType.font(15, relativeTo: .subheadline))
        .foregroundStyle(palette.quiet)
    }

    @ViewBuilder private func counts(_ packs: [CommandCenterHome.PackCard], awaiting: Int) -> some View {
        Text("\(packs.reduce(0) { $0 + $1.running }) running")
        Text("\(packs.reduce(0) { $0 + $1.queued }) queued")
        Text("\(awaiting) awaiting you")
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
            }
        }
    }

    @ViewBuilder private func deckBanner(_ deck: PackDeck) -> some View {
        let phase = openingPhase(.activityDeck)
        if !deck.needsOwner.isEmpty {
            ClearTheDeckBanner(deck: deck, palette: palette, openingPhase: phase) { activateDeck() }
        } else {
            Button(action: activateDeck) {
                HStack {
                    Label("Clear the deck · You’re caught up", systemImage: "rectangle.stack.badge.person.crop")
                        .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                    Spacer(minLength: 0)
                    ChatOpeningIndicator(phase: phase, palette: palette)
                }
                .padding(16)
                .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
            .chatOpeningAccessibility(phase)
        }
    }

    private func activateDeck() {
        if openingPhase(.activityDeck) != nil {
            selectChat(.activityDeck, "deck conversation", nil)
        } else if prepareDeck() {
            showingDeck = true
        }
    }

    private enum FinishedRow: Identifiable {
        case task(MobileWork.Finished), verified(CommandCenterHome.VerifiedOutcome)
        var pack: String {
            switch self { case .task(let row): row.pack; case .verified(let row): row.pack }
        }
        var at: Double {
            switch self { case .task(let row): row.at; case .verified(let row): row.at }
        }
        var id: String {
            switch self { case .task(let row): "task/" + row.pack + "/" + row.id; case .verified(let row): row.id }
        }
    }

    private func recentFinishes(_ data: CommandCenterHome) -> [FinishedRow] {
        let tasks: [FinishedRow] = (data.mobileWork?.finished ?? []).map { .task($0) }
        let verified: [FinishedRow] = (data.verifiedOutcomes ?? []).map { .verified($0) }
        let rows = (tasks + verified).filter { row in row.at > (since[row.pack] ?? 0) }
        return rows.sorted { lhs, rhs in
            if lhs.at == rhs.at { return lhs.id < rhs.id }
            return lhs.at > rhs.at
        }
    }

    @ViewBuilder private func finishedSection(_ data: CommandCenterHome) -> some View {
        let rows = recentFinishes(data)
        if !rows.isEmpty {
            WorkShelf(title: since.isEmpty ? "Recently finished" : "Finished since you were here",
                      systemImage: "checkmark.circle", rows: rows, id: \.id, palette: palette) { item, _ in
                VStack(alignment: .leading, spacing: 0) {
                    switch item {
                    case .verified(let row): verifiedOutcomeRow(row)
                    case .task(let row):
                        feedRow(title: row.title, detail: row.agent + " · " + row.packName, state: "Finished",
                                icon: "checkmark.circle", date: Date(timeIntervalSince1970: row.at / 1000),
                                target: row.target, row: .activityOutcome(item.id))
                        if let artifact = row.artifact {
                            Link(destination: artifact.url) { Label(artifact.label, systemImage: "arrow.up.right") }
                                .font(.subheadline.weight(.semibold)).padding(.leading, 54).frame(minHeight: 44)
                        }
                    }
                }
            }
        }
    }

    private func workRow(_ item: CommandCenterHome.Activity, row: ChatOpeningRow, active: Bool) -> some View {
        let contacts = projects.first { $0.id == item.pack }?.contacts
        let member = contacts?.first { contact in
            item.avatarKey.map { contact.member == $0 } ?? (contact.thread == item.thread)
        }
        return RunningWorkCard(item: item, pack: data?.packs.first { $0.id == item.pack }, member: member, server: client.config.api,
                        palette: palette, active: active, phase: openingPhase(row)) {
            selectChat(row, item.title, item.target)
        }
    }

    private func outcomeRow(_ row: CommandCenterHome.Outcome, packName: String?) -> some View {
        let title = row.name.range(of: "^[a-z0-9]+(?:[-_][a-z0-9]+)+$", options: .regularExpression) == nil
            ? row.name
            : row.name.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ").capitalized
        return feedRow(title: title, detail: [packName, row.summary].compactMap { $0 }.joined(separator: " · "),
                state: row.state.replacingOccurrences(of: "_", with: " ").capitalized,
                icon: ["failed", "blocked", "attention", "cancelled"].contains(row.state) ? "exclamationmark.circle" : "checkmark.circle",
                date: Date(timeIntervalSince1970: row.at / 1000), target: row.target, row: .activityOutcome(row.id))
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
                    Text((row.kind == "sentry.resolved" ? "Sentry resolved" : "Verified") + " · " + WolfpackDate.label(row.date))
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
                         date: Date?, target: CommandCenterHome.Target, row: ChatOpeningRow) -> some View {
        let phase = openingPhase(row)
        return Button { selectChat(row, title, target) } label: {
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
                    Text(date.map { state + " · " + WolfpackDate.label($0) } ?? state)
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                        .foregroundStyle(palette.quiet)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                ChatOpeningIndicator(phase: phase, palette: palette)
                    .padding(.top, 6)
            }
            .padding(.vertical, 12)
            .frame(minHeight: 66)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .chatOpeningAccessibility(phase)
    }

    private func empty(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
    }

    private func latency(_ ms: Double?) -> String {
        ms.map { ($0 / 1000).formatted(.number.precision(.fractionLength(1))) + "s" } ?? "—"
    }

    private func usd(_ value: Double?) -> String {
        value?.formatted(.currency(code: "USD")) ?? "—"
    }

    private var costSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                WorkSectionHeading("Cost & efficiency", systemImage: "chart.bar", palette: palette)
                Spacer()
                if let meter = costs?.meter {
                    Button {
                        selectChat(.activityOutcome("meter-cost"), "Meter", meter.target)
                    } label: {
                        Label("Meter", systemImage: "arrow.up.right").font(.subheadline.weight(.semibold))
                    }.buttonStyle(.plain).foregroundStyle(palette.accent)
                }
            }
            if let costs {
                if let error = costs.error { empty(error) }
                else if costs.entryCount > 0 {
                    Text("Shared operating run rate")
                        .font(.subheadline).foregroundStyle(palette.quiet)
                    Text(usd(costs.pool.runRateMonthly) + " / mo")
                        .font(.title2.weight(.semibold)).monospacedDigit()
                    Text(usd(costs.pool.runRateDaily) + " / day · " + usd(costs.pool.cashFundingMonthly) + " funding / mo")
                        .font(.caption).foregroundStyle(palette.quiet)
                    HStack(alignment: .top) {
                        costMetric("Paid · 30 days", usd(costs.pool.cash30))
                        costMetric("Prepaid · 30 days", usd(costs.pool.prepaid30))
                    }
                } else { empty("Add cost entries in the desktop console.") }
                if let usage = costs.cloudUsage {
                    Divider()
                    Text(WolfpackDate.billingMonth(usage.month).map { "Fly · " + $0 + " (UTC)" } ?? "Fly usage")
                        .font(.subheadline.weight(.semibold))
                    ForEach(usage.rows, id: \.scope) { row in
                        let label = row.scope == "organization" ? "Wolfpack org" : "Personal trial app"
                        let amount = row.providerUsd.map { String(format: "$%.4f", $0) } ?? "Pending"
                        HStack {
                            Text(label)
                            Spacer()
                            Text(amount).monospacedDigit()
                        }.font(.subheadline)
                        if let checked = row.checked {
                            Text("Before credits · " + WolfpackDate.label(Date(timeIntervalSince1970: checked / 1000)))
                                .font(.caption).foregroundStyle(palette.quiet)
                        }
                    }
                    let estimate = usage.rows.reduce(0.0) { $0 + $1.estimateUsd }
                    let machines = usage.rows.reduce(0) { $0 + $1.machines }
                    let pending = usage.rows.reduce(0) { $0 + $1.pending }
                    Text("Worker estimate \(String(format: "$%.4f", estimate)) · \(machines) Machines · \(pending) pending or unmeasured")
                        .font(.caption).foregroundStyle(palette.quiet)
                    Text("Usage can lag by hours. Estimates include idle time and stay separate from payments and model spend.")
                        .font(.caption).foregroundStyle(palette.quiet)
                }
                if let evidence = costs.evidence {
                    HStack(alignment: .top) {
                        costMetric("API reference · 7 days", usd(evidence.coverage.current.apiReferenceUsd))
                        costMetric("Previous 7 days", usd(evidence.coverage.previous.apiReferenceUsd))
                    }
                    if let cohort = evidence.cohorts?.first, let sample = cohort.current {
                        Text("\(cohort.member) · p50 \(latency(sample.p50Ms)) · p90 \(latency(sample.p90Ms)) · \(sample.failed) failed · \(sample.measured)/\(sample.calls) measured")
                            .font(.caption).foregroundStyle(palette.quiet)
                    }
                    if let leader = evidence.leaders.first {
                        Text("Top cost driver: " + leader.member + " · " + usd(leader.apiReferenceUsd))
                            .font(.caption.weight(.medium)).foregroundStyle(palette.quiet)
                    }
                }
                Text("Cash savings require reconciled charges and matched acceptance checks.")
                    .font(.caption).foregroundStyle(palette.quiet)
                if let change = costs.meter?.recommendation?.changes.first {
                    Text(change.title).font(.subheadline.weight(.semibold))
                    Text(change.detail).font(.caption).foregroundStyle(palette.quiet)
                } else { empty("Meter is collecting evidence for its next recommendation.") }
                if let evaluation = costs.evaluations?.first {
                    Text(evaluation.subject + " · " + (evaluation.verdict == "accepted" ? "Accepted" : evaluation.verdict == "acceptance_failed" ? "Acceptance failed" : "Acceptance pending"))
                        .font(.subheadline.weight(.semibold))
                    Text("\(evaluation.baseline.model): \(evaluation.baseline.accepted)/\(evaluation.cases) · \(evaluation.candidate.model): \(evaluation.candidate.accepted)/\(evaluation.cases)")
                        .font(.caption).foregroundStyle(palette.quiet)
                    Text(evaluation.provenance == "owner_transcribed" ? "Owner-transcribed from Gauge report" : "Gauge-recorded evaluation").font(.caption).foregroundStyle(palette.quiet)
                    Text(evaluation.finding).font(.caption).foregroundStyle(palette.quiet)
                    Button("Open Gauge’s evidence") { selectChat(.activityOutcome("gauge-cost"), "Gauge", evaluation.target) }
                        .font(.caption.weight(.semibold)).foregroundStyle(palette.accent)
                } else { empty("Matched acceptance pending.") }
                Text("Cash savings unverified").font(.caption.weight(.semibold))
                if let error = costs.evidenceError { empty(error) }
                DisclosureGroup("Cost details", isExpanded: $costDetails) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Operating rate 7 days ago: " + usd(costs.priorPool.runRateMonthly))
                        Text("Attributed to Wolfpack: " + usd(costs.attributed.runRateMonthly) + " / mo")
                        Text("Unallocated: " + usd(costs.unallocated.runRateMonthly) + " / mo")
                        Text("Monthly estimates: " + usd(costs.pool.estimateMonthly))
                        Text("Reported model charges · 7 days: " + usd(costs.evidence?.coverage.current.reportedUsd))
                        ForEach(Array(costs.missing.enumerated()), id: \.offset) { _, item in Text(item) }
                    }.font(.caption).foregroundStyle(palette.quiet).frame(maxWidth: .infinity, alignment: .leading)
                }.font(.subheadline)
            } else if let costError { empty(costError) }
            else { WolfpackLoadingLine("Loading costs", palette: palette) }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
        .accessibilityIdentifier("command-center-cost")
    }

    private func costMetric(_ title: String, _ amount: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption).foregroundStyle(palette.quiet)
            Text(amount).font(.subheadline.weight(.semibold)).monospacedDigit()
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func reloadCosts() async {
        do {
            let result = try await client.commandCenterCost()
            guard !Task.isCancelled else { return }
            costs = result
            costError = nil
        } catch {
            if !Task.isCancelled { costError = "Cost information is unavailable." }
        }
    }

    private func reload(refreshReports: Bool = false) async {
        do {
            let readReports = admin && (refreshReports || reportsChecked.map { Date().timeIntervalSince($0) >= 60 } ?? true)
            let loaded = try await client.commandCenterHome(admin: admin, activityFeed: true, workFeed: true, recentReports: readReports)
            // Keep the selected row at its current position during the open.
            guard !Task.isCancelled, !isOpeningChat() else { return }
            if readReports { reports = loaded.recentReports; reportsChecked = Date() }
            data = loaded
            let previous = UserDefaults.standard.dictionary(forKey: visitKey) as? [String: Double] ?? [:]
            var seen = previous
            for row in loaded.mobileWork?.finished ?? [] { seen[row.pack] = max(seen[row.pack] ?? 0, row.at) }
            for row in loaded.verifiedOutcomes ?? [] { seen[row.pack] = max(seen[row.pack] ?? 0, row.at) }
            if seen != previous { UserDefaults.standard.set(seen, forKey: visitKey) }
            if admin { peoplePending = loaded.peoplePending }
            error = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled, !isOpeningChat() { self.error = "Couldn’t refresh work." }
        }
    }
}

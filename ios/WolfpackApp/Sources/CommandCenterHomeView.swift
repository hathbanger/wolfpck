import SwiftUI
import WolfpackKit
import WolfpackUI

/// The owner's live activity feed. Each visible row takes you to the
/// conversation that produced it; the decision queue stays at the top.
struct CommandCenterHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let admin: Bool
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
    @State private var checkedAt: Date?
    @State private var showingDeck = false
    @State private var deckDestination: CommandCenterHome.Target?
    @Environment(\.scenePhase) private var scene

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                status
                if let data {
                    deckBanner(data.deck)
                    if admin { costSection }
                    VStack(alignment: .leading, spacing: 8) {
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
                    }
                    if let verified = data.verifiedOutcomes, !verified.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            sectionTitle("Verified outcomes")
                            VStack(spacing: 0) {
                                ForEach(verified) { row in
                                    verifiedOutcomeRow(row)
                                    if row.id != verified.last?.id { divider }
                                }
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 8) {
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
                    }
                } else if error == nil {
                    WolfpackLoadingLine("Loading activity", palette: palette)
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
            await reload()
            if admin { await reloadCosts() }
        }
        .task(id: scene == .active && visible && admin) {
            guard scene == .active, visible, admin else { return }
            while !Task.isCancelled {
                await reloadCosts()
                do { try await Task.sleep(for: .seconds(300)) } catch { break }
            }
        }
        .accessibilityIdentifier("mobile-activity-feed")
        .task(id: scene == .active && visible) {
            guard scene == .active, visible else { return }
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

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    private func workRow(_ row: CommandCenterHome.Activity) -> some View {
        feedRow(title: row.summary ?? row.title, detail: row.packName + " · " + row.agent,
                state: row.state == "queued" ? "Queued" : "Working", icon: row.state == "queued" ? "clock" : "waveform.path",
                date: row.at > 0 ? row.date : nil, target: row.target, row: .activityWork(row.scopedID))
            .accessibilityIdentifier("active-work-item-" + row.id)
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
                    Text(date.map { state + " · " + $0.formatted(.relative(presentation: .named)) } ?? state)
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

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 54).accessibilityHidden(true)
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
                sectionTitle("Cost & efficiency")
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
                        costMetric("Paid · 30d", usd(costs.pool.cash30))
                        costMetric("Prepaid · 30d", usd(costs.pool.prepaid30))
                    }
                } else { empty("Add cost entries in the desktop console.") }
                if let evidence = costs.evidence {
                    HStack(alignment: .top) {
                        costMetric("API reference · 7d", usd(evidence.coverage.current.apiReferenceUsd))
                        costMetric("Previous 7d", usd(evidence.coverage.previous.apiReferenceUsd))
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
                        Text("Operating rate 7d ago: " + usd(costs.priorPool.runRateMonthly))
                        Text("Attributed to Wolfpack: " + usd(costs.attributed.runRateMonthly) + " / mo")
                        Text("Unallocated: " + usd(costs.unallocated.runRateMonthly) + " / mo")
                        Text("Monthly estimates: " + usd(costs.pool.estimateMonthly))
                        Text("Reported model charges · 7d: " + usd(costs.evidence?.coverage.current.reportedUsd))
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

    private func reload() async {
        do {
            let loaded = try await client.commandCenterHome(admin: admin, activityFeed: true)
            // Keep the selected row at its current position during the open.
            guard !Task.isCancelled, !isOpeningChat() else { return }
            data = loaded
            checkedAt = Date()
            if admin { peoplePending = loaded.peoplePending }
            error = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled, !isOpeningChat() { self.error = "Couldn’t refresh activity." }
        }
    }
}

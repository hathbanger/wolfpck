import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackWorkItem: Identifiable {
    enum Section: String, CaseIterable {
        case attention = "Needs attention"
        case active = "In progress"
        case queued = "Queued"
    }

    enum StopAction: Equatable {
        case reply(queued: Int)
        case task(root: String, thread: String, epoch: Int)

        var title: String {
            switch self { case .reply: "Stop reply"; case .task: "Stop task" }
        }
    }

    let id: String
    let member: WolfpackMember
    let thread: String
    let entry: String?
    let title: String
    let status: String
    let section: Section
    let recoverable: Bool
    let stop: StopAction?

    static func grouped(snapshot: PackSnapshot, members: [WolfpackMember], fromPersonalChats: Bool = false) -> [Section: [Self]] {
        let membersByID = Dictionary(uniqueKeysWithValues: members.map { ($0.id, $0) })
        let visibleThreads = fromPersonalChats ? Array(personalThreads(in: snapshot).values) : snapshot.threads
        let threadOwners = Dictionary(uniqueKeysWithValues: visibleThreads.map { ($0.id, $0.owner) })
        let cancelled = Set((snapshot.raw["roots"]?.array ?? []).compactMap { root in
            root["cancelled"]?.number == 1 || root["cancelled"]?.bool == true ? root["id"]?.string : nil
        })
        let events = snapshot.events.filter { $0.hidden != 1 }
        let failures = PackChatFailures(snapshot: snapshot)
        let requests = Dictionary(events.compactMap { event -> (String, ChatEvent)? in
            guard event.isOwner, let task = event.task, let text = event.text, !text.isEmpty else { return nil }
            return (task, event)
        }, uniquingKeysWith: { first, _ in first })
        let eventsByID = Dictionary(uniqueKeysWithValues: events.map { ($0.id, $0) })
        let activityByTask = Dictionary((snapshot.raw["conversationWork"]?.array ?? []).compactMap { row -> (String, JSONValue)? in
            row["id"]?.string.map { ($0, row) }
        }, uniquingKeysWith: { first, _ in first })
        let pendingInputs = Dictionary(snapshot.cards.compactMap { card -> (String, JSONValue)? in
            guard card["state"]?.string == "pending", let kind = card["kind"]?.string,
                  ["input", "choice"].contains(kind) else { return nil }
            return card["task"]?.string.map { ($0, card) }
        }, uniquingKeysWith: { first, _ in first })
        let cardEvents = Dictionary(grouping: events.filter { $0.kind == "card" }) { $0.body["id"]?.string ?? "" }
        let approvals = PackAssignmentApprovals(snapshot: snapshot)
        let approvalEvents = Dictionary(events.compactMap { event -> (String, ChatEvent)? in
            guard let task = event.task, approvals.covers(event) else { return nil }
            return (task, event)
        }, uniquingKeysWith: { _, latest in latest })
        var trackedOrigins = Set<String>()
        let tasks = snapshot.tasks.reversed().compactMap { task -> Self? in
            let work = activityByTask[task.id]
            let rootCancelled = cancelled.contains(task.root)
            let stopping = work?["state"]?.string == "cancelling"
            let reviewRequired = rootCancelled && task.state == "interrupted" && work?["updateKind"]?.string == "interrupted"
            guard !rootCancelled || stopping || reviewRequired,
                  let presentation = presentation(for: stopping ? "running" : task.state),
                  let owner = threadOwners[task.thread].flatMap({ membersByID[$0] }) else { return nil }
            let related = work?["origin"]?.string.flatMap { eventsByID[$0] }
            let origin = related.flatMap { fromPersonalChats && ($0.thread != task.thread || !$0.isOwner) ? nil : $0 }
                ?? requests[task.id].flatMap { fromPersonalChats && $0.thread != task.thread ? nil : $0 }
            if let origin { trackedOrigins.insert(origin.id) }
            let input = pendingInputs[task.id]
            let card = input.flatMap { value in
                value["id"]?.string.flatMap { id in
                    cardEvents[id]?.first { event in
                        threadOwners[event.thread] != nil &&
                            PackOwnerQuestion(card: value, task: task, event: event, rootCancelled: rootCancelled) == .pending
                    }
                }
            }
            let approval = task.state == "waiting_for_approval" ? approvalEvents[task.id] : nil
            let visibleApproval = approval.flatMap { $0.thread == task.thread ? $0 : nil }
            let assignment = visibleApproval.flatMap { approvals.approval(for: $0, members: membersByID, pending: true) }
            if fromPersonalChats && card == nil && visibleApproval == nil && origin == nil { return nil }
            let entry = card?.id ?? visibleApproval?.id ?? failures.tasks[task.id]?.anchor ?? origin?.id
            let title = (card == nil ? nil : input?["scope"]?["question"]?.string)
                ?? assignment?.question ?? task.displayTitle ?? work?["displayTitle"]?.string ?? origin?.text ?? (fromPersonalChats ? "" : task.input)
            let stoppable = work != nil && !rootCancelled && !stopping && task.parent == nil &&
                ["queued", "running", "waiting_for_teammate", "waiting_for_input", "waiting_for_approval", "review_pending"].contains(task.state)
            let stop: StopAction? = stoppable ? task.epoch.map { .task(root: task.root, thread: task.thread, epoch: $0) } : nil
            return .init(id: task.id, member: membersByID[task.owner] ?? owner, thread: card?.thread ?? task.thread,
                         entry: entry, title: summary(title),
                         status: stopping ? "Stopping" : reviewRequired ? "Review external action" : presentation.label,
                         section: presentation.section, recoverable: failures.tasks[task.id] != nil, stop: stop)
        }
        let pendingReplies = (snapshot.raw["conversationTurns"]?.array ?? []).reversed().compactMap { turn -> Self? in
            guard let id = turn["id"]?.string, !trackedOrigins.contains(id),
                  let event = eventsByID[id], let title = event.text, event.isOwner,
                  let state = turn["state"]?.string, let presentation = presentation(for: state),
                  let owner = threadOwners[event.thread].flatMap({ membersByID[$0] }) else { return nil }
            let stop: StopAction? = ["queued", "running"].contains(state)
                ? turn["queued"]?.number.flatMap { Int(exactly: $0) }.map { .reply(queued: $0) } : nil
            return .init(id: id, member: owner, thread: event.thread, entry: failures.replies[id]?.anchor ?? id, title: summary(title),
                         status: presentation.label, section: presentation.section, recoverable: failures.replies[id] != nil, stop: stop)
        }
        var sections = Dictionary(grouping: tasks + pendingReplies, by: \.section)
        if let attention = sections[.attention] {
            let recoveries = attention.filter(\.recoverable).sorted {
                ($0.entry.flatMap { eventsByID[$0]?.at } ?? 0) > ($1.entry.flatMap { eventsByID[$0]?.at } ?? 0)
            }
            sections[.attention] = attention.filter { !$0.recoverable } + recoveries
        }
        return sections
    }

    private static func presentation(for state: String) -> (section: Section, label: String)? {
        switch state {
        case "waiting_for_input": (.attention, "Waiting for your answer")
        case "waiting_for_approval": (.attention, "Approval needed")
        case "blocked": (.attention, "Task blocked")
        case "interrupted": (.attention, "Task interrupted")
        case "failed": (.attention, "Reply interrupted")
        case "stopped": (.attention, "Reply stopped")
        case "waiting_for_teammate": (.active, "Waiting for a teammate")
        case "review_pending": (.active, "In review")
        case "running": (.active, "Working")
        case "queued": (.queued, "Queued")
        default: nil
        }
    }

    private static func summary(_ text: String) -> String {
        let text = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return text.isEmpty ? "Agent task" : String(text.prefix(180))
    }
}

struct PackWorkView: View {
    let items: [PackWorkItem.Section: [PackWorkItem]]
    let palette: WolfpackPalette
    let open: (PackWorkItem) -> Void
    let stop: ((PackWorkItem, PackWorkItem.StopAction) async throws -> Void)?
    let connected: Bool
    let paused: Bool
    @State private var stopConfirmation: PackWorkItem?
    @State private var stopping: Set<String> = []
    @State private var requestedStops: [String: PackWorkItem.StopAction] = [:]
    @State private var stopError: String?
    @State private var showsEarlierFailures = false
    @State private var query = ""

    private var terms: [String] { query.split(whereSeparator: \.isWhitespace).map(String.init) }

    var body: some View {
        let search = terms
        let matches = items.mapValues { rows in
            rows.filter { item in
                let fields = [item.title, item.member.name, item.status]
                return search.allSatisfy { term in fields.contains { $0.localizedStandardContains(term) } }
            }
        }
        VStack(spacing: 0) {
            if !connected || paused {
                Label(paused ? "Pack paused" : "Reconnecting · Last known work",
                      systemImage: paused ? "pause.circle" : "arrow.clockwise")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
            }
            if items.isEmpty {
                VStack(spacing: 9) {
                    Image(systemName: "tray").font(.system(size: 24)).foregroundStyle(palette.quiet)
                    Text("No active work").font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                searchField
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        if matches.values.allSatisfy(\.isEmpty) {
                            Text("No matching work")
                                .font(WolfpackType.font(16, relativeTo: .headline))
                                .foregroundStyle(palette.quiet)
                        }
                        ForEach(PackWorkItem.Section.allCases, id: \.self) { section in
                            if let rows = matches[section], !rows.isEmpty {
                                sectionView(section, rows: rows, searching: !search.isEmpty)
                            }
                        }
                    }
                    .padding(16)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .confirmationDialog("Stop this work?", isPresented: Binding(
            get: { stopConfirmation != nil }, set: { if !$0 { stopConfirmation = nil } }
        ), titleVisibility: .visible, presenting: stopConfirmation) { item in
            if let action = item.stop {
                Button(action.title, role: .destructive) { requestStop(item, action: action) }
            }
            Button("Keep going", role: .cancel) {}
        } message: { item in
            Text(item.title)
        }
        .alert("Stop work", isPresented: Binding(
            get: { stopError != nil }, set: { if !$0 { stopError = nil } }
        )) { Button("OK", role: .cancel) {} } message: {
            Text(stopError ?? "")
        }
    }

    private func requestStop(_ item: PackWorkItem, action: PackWorkItem.StopAction) {
        guard connected, let stop, !stopping.contains(item.id), requestedStops[item.id] != action else { return }
        stopping.insert(item.id)
        Task {
            defer { stopping.remove(item.id) }
            do {
                try await stop(item, action)
                requestedStops[item.id] = action
            } catch { stopError = error.localizedDescription }
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
            TextField("Find work or an agent", text: $query)
                .font(WolfpackType.font(15, relativeTo: .body))
                .accessibilityIdentifier("pack-work-search")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .accessibilityLabel("Clear work search")
            }
        }
        .padding(.leading, 10)
        .padding(.trailing, 4)
        .frame(minHeight: 44)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
        .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line).allowsHitTesting(false) }
        .padding(.horizontal, 16)
        .padding(.top, 12)
    }

    private func sectionView(_ section: PackWorkItem.Section, rows: [PackWorkItem], searching: Bool) -> some View {
        let recoveries = rows.filter(\.recoverable)
        let visible = searching || showsEarlierFailures || recoveries.count <= 4
            ? rows : rows.filter { !$0.recoverable } + Array(recoveries.prefix(4))
        return VStack(alignment: .leading, spacing: 6) {
            Text(section.rawValue)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(section == .attention ? palette.accent : palette.quiet)
                .accessibilityAddTraits(.isHeader)
            LazyVStack(spacing: 0) {
                ForEach(visible) { item in
                    if item.id != visible.first?.id {
                        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 48)
                    }
                    HStack(spacing: 0) {
                        Button { open(item) } label: {
                            HStack(alignment: .top, spacing: 9) {
                                WolfpackFace(color: item.member.color, glasses: item.member.glasses)
                                    .frame(width: 26, height: 26)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.title).font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                        .lineLimit(2)
                                        .foregroundStyle(palette.ink)
                                    Text(item.member.name + " · " + item.status)
                                        .font(WolfpackType.font(12, relativeTo: .caption))
                                        .foregroundStyle(palette.quiet)
                                }
                                Spacer(minLength: 4)
                                Image(systemName: "arrow.up.right").font(.caption)
                                    .foregroundStyle(palette.quiet)
                                    .accessibilityHidden(true)
                            }
                            .padding(11)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(item.title)
                        .accessibilityValue(item.member.name + ", " + item.status)
                        .accessibilityHint("Opens this work in chat")
                        if stop != nil, let action = item.stop {
                            let waiting = stopping.contains(item.id) || requestedStops[item.id] == action
                            Button(waiting ? "Stopping…" : "Stop") { stopConfirmation = item }
                                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                .foregroundStyle(palette.accent)
                                .frame(minWidth: 48, minHeight: 44)
                                .padding(.trailing, 10)
                                .buttonStyle(.plain)
                                .accessibilityLabel(action.title + " for " + item.member.name)
                                .disabled(waiting || !connected)
                        }
                    }
                }
                if !searching && recoveries.count > 4 {
                    Button(showsEarlierFailures ? "Show fewer failures" : "Show \(recoveries.count - 4) more failures") {
                        showsEarlierFailures.toggle()
                    }
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .buttonStyle(.plain)
                }
            }
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
            .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line) }
        }
    }
}

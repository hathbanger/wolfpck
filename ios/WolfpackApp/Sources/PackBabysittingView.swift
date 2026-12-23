import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackBabysittingView: View {
    typealias Watch = PullRequestWatches.Watch

    enum Filter: String, CaseIterable {
        case watching = "Watching"
        case finished = "Finished"
        case all = "All"

        func includes(_ watch: Watch) -> Bool {
            switch self {
            case .watching: watch.watching
            case .finished: watch.finished
            case .all: true
            }
        }
    }

    enum Group: String, CaseIterable {
        case attention = "Needs attention"
        case inHand = "In hand"
        case monitoring = "Monitoring"
        case inactive = "Inactive"
        case finished = "Finished"

        init(_ watch: Watch) {
            if watch.finished { self = .finished }
            else if !watch.watching { self = .inactive }
            else if ["attention", "decision", "maintainer"].contains(watch.care?.group) { self = .attention }
            else if watch.care?.group == "care" { self = .inHand }
            else if watch.error != nil || watch.conflicts || watch.review == "CHANGES_REQUESTED" || watch.checksFailed {
                self = .attention
            } else { self = .monitoring }
        }
    }

    let pack: String
    let client: WolfpackClient
    let palette: WolfpackPalette
    let canCheck: Bool
    let canAuthorizeMerges: Bool
    let watchers: [WolfpackMember]
    let signedOut: () async -> Void
    let openChat: (String) -> Void

    @State private var desk: PullRequestWatches?
    @State private var filter = Filter.watching
    @State private var query = ""
    @State private var expanded: String?
    @State private var observationSections: Set<WatchObservationEvidence.Section> = []
    @State private var reload = 0
    @State private var connectionError: String?
    @State private var submitting: String?
    @State private var feedback: (watch: String, text: String, failed: Bool)?
    @State private var confirmingPause: Watch?
    @State private var confirmingMerge: Watch?
    @State private var recoveringChange: (watch: String, change: WatchChange)?
    @State private var composing = false
    @State private var addNotice: String?
    @State private var reveal: String?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Refresh: Equatable {
        let revision: Int
        let expanded: String?
    }

    private var refresh: Refresh? {
        scenePhase == .active ? Refresh(revision: reload, expanded: expanded) : nil
    }

    private enum WatchChange {
        case pause(Bool)
        case merge(Bool)

        var completed: String {
            switch self {
            case .pause(let paused): paused ? "Watch paused" : "Watch resumed"
            case .merge(let enabled): enabled ? "Merge when ready enabled" : "Merge when ready turned off"
            }
        }

        func matches(_ watch: Watch?) -> Bool {
            switch self {
            case .pause(let paused): watch?.status == (paused ? "paused" : "watching")
            case .merge(let enabled): watch?.merge?.enabled == enabled
            }
        }
    }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                content
            }
            .onChange(of: revealTarget) { _, target in
                guard let target else { return }
                withAnimation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.9)) {
                    reader.scrollTo(target, anchor: .top)
                }
                reveal = nil
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(palette.ink)
        .onChange(of: expanded) { _, _ in observationSections.removeAll() }
        .task(id: refresh) {
            guard let refresh else { return }
            await watchUpdates(expanded: refresh.expanded)
        }
    }

    private var revealTarget: String? {
        desk?.watches.first { $0.id == reveal && filter.includes($0) }?.id
    }

    private var watchActionBusy: Bool { submitting != nil || recoveringChange != nil }

    private var content: some View {
        LazyVStack(alignment: .leading, spacing: 16) {
            if let connectionError { connectionNotice(connectionError) }
            if let desk {
                overview(desk)
                if let addNotice {
                    Text(addNotice).font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .foregroundStyle(palette.accent)
                }
                let grouped = Dictionary(grouping: filtered(desk.watches), by: Group.init)
                if grouped.isEmpty && (!composing || !desk.watches.isEmpty) { empty(hasWatches: !desk.watches.isEmpty) }
                ForEach(Group.allCases, id: \.self) { group in
                    if let watches = grouped[group] {
                        VStack(alignment: .leading, spacing: 7) {
                            Text(group.rawValue)
                                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                                .foregroundStyle(group == .attention ? palette.accent : palette.quiet)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(watches) { watch in row(watch, paused: desk.paused).id(watch.id) }
                        }
                    }
                }
            } else if connectionError == nil {
                WolfpackLoadingLine("Opening Babysitting", palette: palette)
            }
        }
        .padding(16)
        .frame(maxWidth: 560, alignment: .leading)
        .frame(maxWidth: .infinity)
    }

    private func filtered(_ watches: [Watch]) -> [Watch] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return watches.filter { watch in
            filter.includes(watch) && (needle.isEmpty || [watch.title, watch.repository, "#\(watch.number)", watch.watcher]
                .contains { $0.localizedStandardContains(needle) })
        }.sorted { ($0.checked, $0.number, $0.id) > ($1.checked, $1.number, $1.id) }
    }

    private func overview(_ desk: PullRequestWatches) -> some View {
        let active = desk.watches.filter(\.watching).count
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(desk.paused ? "Pack paused" : active == 1 ? "1 active watch" : "\(active) active watches")
                    .font(WolfpackType.font(24, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if canCheck && !watchers.isEmpty && !composing {
                    Button {
                        addNotice = nil
                        setComposer(open: true)
                    } label: { actionLabel("Add PR", icon: "plus") }
                        .buttonStyle(.plain)
                        .disabled(connectionError != nil)
                        .accessibilityIdentifier("add-pr-watch")
                }
            }
            if composing {
                PullRequestWatchComposer(pack: pack, client: client, watchers: watchers, palette: palette,
                                         cancel: { setComposer(open: false) }, signedOut: signedOut, added: addedWatch)
            }
            if !desk.watches.isEmpty || !composing { filters }
        }
    }

    private var filters: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 5) {
                ForEach(Filter.allCases, id: \.self) { value in
                    Button {
                        filter = value
                        expanded = nil
                    } label: {
                        Text(value.rawValue)
                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(filter == value ? palette.accent.opacity(0.13) : .clear, in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(filter == value ? palette.ink : palette.quiet)
                    .accessibilityAddTraits(filter == value ? .isSelected : [])
                    .accessibilityIdentifier("watch-filter-" + value.rawValue.lowercased())
                }
            }
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
                TextField("Find a PR watch", text: $query, prompt: Text("Find a PR watch").foregroundStyle(palette.quiet))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                if !query.isEmpty {
                    Button("Clear search", systemImage: "xmark") { query = "" }
                        .labelStyle(.iconOnly).buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                }
            }
            .font(WolfpackType.font(15, relativeTo: .body))
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
            .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line) }
        }
    }

    private func setComposer(open: Bool) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { composing = open }
    }

    private func addedWatch(_ result: StartedPullRequestWatch) {
        setComposer(open: false)
        query = ""
        filter = result.status == "finished" ? .finished : .watching
        expanded = result.watchId
        reveal = result.watchId
        addNotice = result.status == "finished" ? "Saved in Finished" : "Watch saved for \(result.watcher)"
        reload += 1
    }

    private func row(_ watch: Watch, paused: Bool) -> some View {
        let open = expanded == watch.id
        let summary = status(watch, paused: paused)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .spring(response: 0.26, dampingFraction: 0.88)) {
                    expanded = open ? nil : watch.id
                    confirmingPause = nil
                    confirmingMerge = nil
                }
            } label: {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("PR #\(watch.number) · \(watch.repository)")
                            .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                            .foregroundStyle(palette.accent)
                        Text(watch.title)
                            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                            .lineLimit(open ? nil : 3)
                        if !open || summary != watch.merge?.detail {
                            Text(summary)
                                .font(WolfpackType.font(13, relativeTo: .footnote))
                                .foregroundStyle(palette.quiet)
                                .lineLimit(open ? nil : 2)
                        }
                        if !open, let checks = watch.checkCounts?.summary {
                            Text(checks)
                                .font(WolfpackType.font(13, relativeTo: .footnote))
                                .foregroundStyle(palette.quiet)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 12, weight: .semibold))
                        .rotationEffect(.degrees(open ? 180 : 0))
                        .foregroundStyle(palette.quiet)
                        .accessibilityHidden(true)
                }
                .padding(13)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint(open ? "Collapse details" : "Show details")
            .accessibilityIdentifier("pr-watch-\(watch.number)")
            if open { details(watch, paused: paused) }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 15))
        .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(open ? palette.accent : palette.line) }
    }

    private func status(_ watch: Watch, paused: Bool) -> String {
        if watch.finished { return watch.state == "MERGED" ? "Merged" : "Closed" }
        if !watch.watching { return watch.status.capitalized }
        if paused { return "Pack paused" }
        if watch.pollState == "queued" { return "Check queued" }
        if watch.pollState == "running" { return "Checking GitHub" }
        if watch.error != nil { return "Last check failed" }
        if let summary = watch.care?.summary, !summary.isEmpty { return summary }
        if watch.conflicts { return "Merge conflict" }
        if watch.review == "CHANGES_REQUESTED" { return "Changes requested" }
        if watch.checksFailed { return "Failing checks" }
        if watch.draft == true { return "Draft pull request" }
        if let required = watch.required, required.met < required.total { return "Required checks outstanding" }
        if watch.ci == "PENDING" || watch.ci == "EXPECTED" { return "Waiting for checks" }
        if watch.review == "REVIEW_REQUIRED" { return "Awaiting review" }
        if watch.ci == "SUCCESS" { return "CI passed" }
        return "Monitoring"
    }

    private func details(_ watch: Watch, paused: Bool) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Rectangle().fill(palette.line).frame(height: 1)
            if watch.required != nil || watch.merge != nil {
                WatchMergeEvidence(watch: watch, paused: paused, palette: palette)
            }
            mergeControls(watch, paused: paused)
            if let observation = watch.observation {
                WatchObservationEvidence(watch: watch, observation: observation, palette: palette,
                                         sections: $observationSections)
            }
            if watch.observation?.checks?.isEmpty != false {
                let namedRequirements = Set((watch.required?.checks ?? []).filter { !$0.met }.map(\.name))
                ForEach(Array(watch.failed.filter { !namedRequirements.contains($0) }.enumerated()), id: \.offset) { _, name in
                    Label(name, systemImage: "exclamationmark.circle").foregroundStyle(palette.accent)
                }
            }
            let revision = watch.head.map { String($0.prefix(8)) }.flatMap { $0.isEmpty ? nil : $0 }
            let branch = watch.merge == nil ? watch.base : nil
            let evidence = [branch, revision,
                            watch.observation == nil ? watch.threads.map { "\($0) open \($0 == 1 ? "thread" : "threads")" } : nil,
                            watch.observation == nil ? watch.comments.map { "\($0) \($0 == 1 ? "comment" : "comments")" } : nil]
                .compactMap { $0 }.joined(separator: " · ")
            if !evidence.isEmpty { Text(evidence) }
            Text("Watcher · \(watch.watcher)")
            if watch.checked > 0 { Text("Observed \(WolfpackDate.label(date(watch.checked), inSentence: true))") }
            if let next = watch.next { Text("Next check \(WolfpackDate.label(date(next), inSentence: true))") }
            if let error = watch.error { Text(error).foregroundStyle(palette.accent) }
            if let feedback, feedback.watch == watch.id {
                Text(feedback.text).foregroundStyle(feedback.failed ? palette.accent : palette.quiet)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { actions(watch, paused: paused) }
                VStack(alignment: .leading, spacing: 4) { actions(watch, paused: paused) }
            }
            if let confirmingPause, confirmingPause.id == watch.id { pauseConfirmation(confirmingPause) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { watchLinks(watch) }
                VStack(alignment: .leading, spacing: 4) { watchLinks(watch) }
            }
        }
        .font(WolfpackType.font(13, relativeTo: .footnote))
        .foregroundStyle(palette.quiet)
        .padding(.horizontal, 13)
        .padding(.bottom, 10)
    }

    @ViewBuilder private func actions(_ watch: Watch, paused: Bool) -> some View {
        if canCheck && watch.watching && !paused {
            Button { requestCheck(watch) } label: {
                actionLabel(submitting == watch.id ? "Requesting…" : "Check now", icon: "arrow.clockwise")
            }
            .buttonStyle(.plain)
            .disabled(watchActionBusy || watch.pollState != nil || connectionError != nil)
            .accessibilityIdentifier("check-pr-watch")
        }
        if canCheck && watch.controlRevision != nil && confirmingPause?.id != watch.id {
            let pause = watch.watching
            Button {
                if pause && (watch.merge?.enabled == true || ["care", "decision"].contains(watch.care?.group)) {
                    confirmingPause = watch
                } else {
                    changeWatch(watch, .pause(pause))
                }
            } label: {
                actionLabel(pause ? "Pause watch" : "Resume watch", icon: pause ? "pause" : "play")
            }
            .buttonStyle(.plain)
            .disabled(watchActionBusy || connectionError != nil || confirmingMerge != nil)
            .accessibilityIdentifier(pause ? "pause-pr-watch" : "resume-pr-watch")
        }
    }

    @ViewBuilder private func mergeControls(_ watch: Watch, paused: Bool) -> some View {
        if canAuthorizeMerges {
            if let confirmingMerge, confirmingMerge.id == watch.id {
                mergeConfirmation(confirmingMerge, current: watch, paused: paused)
            } else if let merge = watch.merge, watch.mergeRevision != nil, merge.enabled || !paused {
                Button {
                    if merge.enabled { changeWatch(watch, .merge(false)) }
                    else { confirmingMerge = watch }
                } label: {
                    actionLabel(merge.enabled ? "Turn off auto-merge" : "Enable merge when ready",
                                icon: merge.enabled ? "xmark" : "arrow.triangle.merge")
                }
                .buttonStyle(.plain)
                .disabled(watchActionBusy || connectionError != nil || confirmingPause != nil)
                .accessibilityIdentifier(merge.enabled ? "disable-pr-merge" : "enable-pr-merge")
            }
        }
    }

    private func mergeConfirmation(_ selection: Watch, current: Watch, paused: Bool) -> some View {
        let isCurrent = current.mergeRevision == selection.mergeRevision && !paused
        return VStack(alignment: .leading, spacing: 6) {
            Text("Merge PR #\(selection.number) into \(selection.base ?? "the selected branch") when ready?")
                .fontWeight(.semibold).foregroundStyle(palette.ink)
            if isCurrent {
                if let head = selection.head { Text("Current commit: \(head.prefix(8))") }
                if selection.draft == true {
                    Text("Babysitter will first mark this draft ready for review.")
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text("This approval applies to the PR, including later commits on the same target branch. The current commit must pass the required checks and reviews before merging.")
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("The watch changed. Close this and review the current PR.")
            }
            HStack(spacing: 8) {
                if isCurrent {
                    Button { changeWatch(selection, .merge(true)) } label: {
                        actionLabel("Enable merge", icon: "checkmark")
                    }
                    .accessibilityIdentifier("confirm-pr-merge")
                    .disabled(watchActionBusy || connectionError != nil)
                }
                Button { confirmingMerge = nil } label: { actionLabel("Cancel", icon: "xmark") }
                    .accessibilityIdentifier("cancel-pr-merge")
            }
            .buttonStyle(.plain)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
    }

    @ViewBuilder private func watchLinks(_ watch: Watch) -> some View {
        if watch.url.scheme == "https", watch.url.host == "github.com" {
            Link(destination: watch.url) { actionLabel("GitHub", icon: "arrow.up.right") }
                .buttonStyle(.plain)
        }
        Button { openChat(watch.thread) } label: { actionLabel("Watcher chat", icon: "bubble.left") }
            .buttonStyle(.plain)
    }

    private func pauseConfirmation(_ watch: Watch) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(watch.merge?.enabled == true
                 ? "Pausing turns off Merge when ready and cancels any unfinished repair."
                 : "Pausing cancels the unfinished repair for this PR.")
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { pauseConfirmationActions(watch) }
                VStack(alignment: .leading, spacing: 4) { pauseConfirmationActions(watch) }
            }
            .buttonStyle(.plain)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 11))
    }

    @ViewBuilder private func pauseConfirmationActions(_ watch: Watch) -> some View {
        Button { changeWatch(watch, .pause(true)) } label: { actionLabel("Pause watch", icon: "pause") }
            .accessibilityIdentifier("confirm-pause-pr-watch")
            .disabled(watchActionBusy || connectionError != nil)
        Button { confirmingPause = nil } label: { actionLabel("Keep watching", icon: "arrow.uturn.backward") }
    }

    private func actionLabel(_ title: String, icon: String) -> some View {
        Label(title, systemImage: icon)
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .foregroundStyle(palette.ink)
            .fixedSize()
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(palette.accent.opacity(0.13), in: Capsule())
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }

    private func date(_ milliseconds: Double) -> Date {
        Date(timeIntervalSince1970: milliseconds / 1000)
    }

    private func connectionNotice(_ message: String) -> some View {
        HStack(spacing: 8) {
            Text(message).frame(maxWidth: .infinity, alignment: .leading)
            Button("Retry") { reload += 1 }
                .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
        }
        .font(WolfpackType.font(13, relativeTo: .footnote))
        .foregroundStyle(palette.quiet)
    }

    private func empty(hasWatches: Bool) -> some View {
        let label = !hasWatches ? "No pull requests are being watched yet" : !query.isEmpty ? "No matching watches" :
            filter == .watching ? "No active watches" : "No finished watches"
        return Text(label)
            .font(WolfpackType.font(15, relativeTo: .body))
            .foregroundStyle(palette.quiet)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 22)
    }

    private func watchUpdates(expanded: String?) async {
        while !Task.isCancelled {
            do {
                let result = try await client.pullRequestWatches(pack: pack, expanded: expanded)
                guard !Task.isCancelled else { return }
                if let change = recoveringChange {
                    let saved = result.watches.first { $0.id == change.watch }
                    let confirmed = change.change.matches(saved)
                    feedback = (change.watch, confirmed ? change.change.completed
                                : "Couldn’t confirm the change. Review the current watch status.", !confirmed)
                    recoveringChange = nil
                    reveal = change.watch
                }
                if let reveal, let saved = result.watches.first(where: { $0.id == reveal }), !filter.includes(saved) {
                    filter = saved.finished ? .finished : .all
                }
                if let expanded,
                   let previous = desk?.watches.first(where: { $0.id == expanded }),
                   let current = result.watches.first(where: { $0.id == expanded }),
                   Group(previous) != Group(current), filter.includes(current) {
                    reveal = expanded
                }
                if desk != result { desk = result }
                connectionError = nil
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
                return
            } catch WolfpackError.server(_, "Unavailable operation") {
                if !Task.isCancelled { connectionError = "Update Wolfpack Server to open Babysitting." }
                return
            } catch {
                guard !Task.isCancelled else { return }
                connectionError = desk == nil ? "Couldn’t load PR watches" : "Watch updates delayed"
            }
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
        }
    }

    private func requestCheck(_ watch: Watch) {
        guard !watchActionBusy else { return }
        submitting = watch.id
        feedback = nil
        Task {
            defer { submitting = nil }
            do {
                try await client.checkPullRequestWatch(pack: pack, watch: watch.id)
                feedback = (watch.id, "Check requested", false)
            } catch WolfpackError.signedOut {
                await signedOut()
            } catch {
                feedback = (watch.id, error.localizedDescription, true)
            }
            reload += 1
        }
    }

    private func changeWatch(_ watch: Watch, _ change: WatchChange) {
        let revision = switch change {
        case .pause: watch.controlRevision
        case .merge: watch.mergeRevision
        }
        guard !watchActionBusy, let revision else { return }
        confirmingPause = nil
        confirmingMerge = nil
        submitting = watch.id
        feedback = (watch.id, "Updating watch…", false)
        Task {
            defer { submitting = nil }
            do {
                let changed = switch change {
                case .pause(let paused):
                    try await client.setPullRequestWatchPaused(pack: pack, watch: watch.id, revision: revision, paused: paused)
                case .merge(let enabled):
                    try await client.setPullRequestWatchMerge(pack: pack, watch: watch.id, revision: revision, enabled: enabled)
                }
                feedback = (watch.id, changed ? change.completed
                            : "Watch changed. Review the current status.", !changed)
            } catch WolfpackError.signedOut {
                await signedOut()
                return
            } catch let error as WolfpackError where !error.isTransientConnectionFailure && error != .invalidResponse {
                feedback = (watch.id, error.localizedDescription, true)
            } catch {
                recoveringChange = (watch.id, change)
                feedback = (watch.id, "Checking watch status…", false)
            }
            reveal = watch.id
            reload += 1
        }
    }
}

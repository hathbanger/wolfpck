import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackRoutinesView: View {
    let pack: String
    let client: WolfpackClient
    let snapshot: PackSnapshot?
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let paused: Bool
    let canManage: Bool
    let canScheduleTasks: Bool
    let connected: Bool
    let signedOut: () async -> Void
    let openChat: (PackRoutines.ChatDestination) -> Void

    @State private var routines: PackRoutines?
    @State private var selected: String?
    @State private var showsPast = false
    @State private var confirmsStop = false
    @State private var attempt = 0
    @State private var unavailable = false
    @State private var actionInFlight = false
    @State private var refreshingAfterAction = false
    @State private var notice: String?
    @State private var actionError: String?
    @State private var runRequests: [String: String] = [:]
    @State private var showingSchedule = false
    @State private var justScheduled: PackRoutines.Item?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var busy: Bool { actionInFlight || refreshingAfterAction }
    private var scheduleAgents: [WolfpackMember] {
        guard let snapshot else { return [] }
        let chats = personalThreads(in: snapshot)
        return members.filter { chats[$0.id] != nil }
    }

    private struct Refresh: Equatable {
        let pack: String
        let attempt: Int
        let active: Bool
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if unavailable { connectionNote }
                if showingSchedule {
                    ScheduleTaskView(agents: scheduleAgents, palette: palette, connected: connected && !unavailable,
                                     cancel: { showingSchedule = false }, save: scheduleTask)
                } else if let routines {
                    let items = routines.items
                    if let item = items.first(where: { $0.id == selected }) ?? justScheduled.flatMap({ $0.id == selected ? $0 : nil }) {
                        detail(item)
                    } else {
                        overview(items)
                    }
                } else if !unavailable {
                    WolfpackLoadingLine("Opening Routines", palette: palette)
                }
            }
            .padding(16)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .id(showingSchedule ? "schedule-task" : selected)
        .accessibilityIdentifier("pack-routines-scroll")
        .scrollDismissesKeyboard(.interactively)
        .task(id: Refresh(pack: pack, attempt: attempt, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            await watch()
        }
    }

    private func watch() async {
        while !Task.isCancelled {
            do {
                let latest = try await client.packRoutines(pack: pack)
                guard !Task.isCancelled else { return }
                if routines != latest { routines = latest }
                if let justScheduled, latest.items.contains(where: { $0.id == justScheduled.id }) {
                    self.justScheduled = nil
                }
                unavailable = false
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
                return
            } catch {
                guard !Task.isCancelled else { return }
                unavailable = true
            }
            refreshingAfterAction = false
            do { try await Task.sleep(for: .seconds(unavailable ? 8 : 10)) } catch { return }
        }
    }

    private var connectionNote: some View {
        HStack(spacing: 10) {
            Label(routines == nil ? "Couldn’t load routines" : "Routine updates delayed", systemImage: "arrow.clockwise")
                .foregroundStyle(palette.quiet)
            Spacer(minLength: 0)
            Button("Retry") { attempt += 1 }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .frame(minHeight: 44)
        }
        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
    }

    private func overview(_ items: [PackRoutines.Item]) -> some View {
        let sections = Dictionary(grouping: items, by: \.section)
        return VStack(alignment: .leading, spacing: 17) {
            if canScheduleTasks && !scheduleAgents.isEmpty {
                actionButton("Schedule task", symbol: "calendar.badge.plus") { showingSchedule = true }
                    .accessibilityIdentifier("open-schedule-task")
            }
            if items.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    heading("No routines yet")
                    hint(canScheduleTasks && !scheduleAgents.isEmpty
                         ? "Give an agent a task to run on a schedule."
                         : "Ask a wolf in chat to follow up at a time you choose.")
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            }
            ForEach(PackRoutines.Section.allCases, id: \.self) { section in
                if let rows = sections[section], section != .past {
                    VStack(alignment: .leading, spacing: 7) {
                        heading(section.rawValue)
                        rowsCard(rows)
                    }
                }
            }
            if let past = sections[.past] {
                VStack(alignment: .leading, spacing: 7) {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { showsPast.toggle() }
                    } label: {
                        HStack(spacing: 8) {
                            heading("Past routines")
                            Text(past.count, format: .number)
                                .font(WolfpackType.font(12, relativeTo: .caption))
                                .monospacedDigit()
                                .foregroundStyle(palette.quiet)
                            Spacer()
                            Image(systemName: showsPast ? "chevron.up" : "chevron.down")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(palette.quiet)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Past routines")
                    .accessibilityValue(showsPast ? "\(past.count), expanded" : "\(past.count), collapsed")
                    if showsPast { rowsCard(past) }
                }
            }
        }
    }

    private func rowsCard(_ items: [PackRoutines.Item]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(items) { item in
                if item.id != items.first?.id {
                    Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 50)
                }
                Button {
                    confirmsStop = false
                    notice = nil
                    actionError = nil
                    selected = item.id
                } label: {
                    HStack(alignment: .top, spacing: 10) {
                        avatar(item)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(item.title)
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .lineLimit(2)
                            HStack(spacing: 5) {
                                if item.section == .working && !paused && !unavailable {
                                    WolfpackLoadingDots(palette: palette)
                                }
                                hint(subtitle(item))
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(palette.quiet)
                            .padding(.top, 5)
                            .accessibilityHidden(true)
                    }
                    .padding(12)
                    .frame(minHeight: 52)
                    .multilineTextAlignment(.leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.ink)
                .accessibilityLabel(item.title)
                .accessibilityValue(subtitle(item))
                .accessibilityIdentifier("routine-" + item.id)
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private func detail(_ item: PackRoutines.Item) -> some View {
        VStack(alignment: .leading, spacing: 15) {
            Button {
                selected = nil
            } label: {
                Label("All routines", systemImage: "chevron.left")
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(busy)

            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    avatar(item)
                    hint([item.name, category(item)].compactMap { $0 }.joined(separator: " · "))
                }
                Text(item.title)
                    .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                    .lineLimit(3)
                    .accessibilityAddTraits(.isHeader)
                if item.section != .scheduled {
                    Text(PackRoutines.statusLabel(item.status))
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .foregroundStyle(item.section == .attention ? palette.accent : palette.quiet)
                }
                if let next = item.nextAt, !paused {
                    Label("Next " + time(next), systemImage: "calendar")
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(palette.accent)
                }
                itemDetails(item)
                actions(item)
                if actionInFlight {
                    WolfpackLoadingLine("Updating routine", palette: palette)
                }
                if let notice { hint(notice).accessibilityIdentifier("routine-action-notice") }
                if let actionError {
                    Label(actionError, systemImage: "exclamationmark.circle")
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.accent)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 15))
            .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(palette.line).allowsHitTesting(false) }

            if case .preset(_, _, let runs) = item {
                heading("Recent checks")
                if runs.isEmpty { hint("No checks yet") }
                ForEach(runs) { run in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(PackRoutines.statusLabel(run.status))
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        hint(time(run.finished ?? run.scheduled))
                        if let summary = run.summary, !summary.isEmpty { hint(summary) }
                        if let recoveredAt = run.recoveredAt { hint("Recovered " + time(recoveredAt)) }
                        if let destination = chat(run.thread, result: .presetRun(task: run.task)) {
                            actionButton(destination.entry == nil ? "Open chat" : "Open result", symbol: "arrow.up.right") {
                                openChat(destination)
                            }
                            .accessibilityIdentifier("routine-run-" + run.task)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }
    }

    @ViewBuilder
    private func itemDetails(_ item: PackRoutines.Item) -> some View {
        switch item {
        case .chat(let chat):
            if chat.watchTitle != nil {
                if let condition = chat.watchCondition { hint("Finish when " + condition) }
                if let observation = chat.watchObservation { hint(observation) }
            } else {
                hint(interval(chat.everyMinutes) + " · " + (chat.occurrences.map {
                    $0 == 1 ? "One occurrence" : "\($0) scheduled occurrences"
                } ?? "Repeats until stopped"))
            }
            if let last = chat.lastRun, chat.status != "stopped" {
                hint("Last run · " + PackRoutines.statusLabel(last))
            }
            if chat.watchTitle == nil && item.title != chat.instruction {
                hint(chat.instruction)
            }
        case .preset(_, let schedule, _):
            if let schedule {
                if schedule.hourly == 1 {
                    hint("Hourly · " + schedule.zone)
                } else {
                    hint((schedule.weekdays == 1 ? "Weekdays" : "Daily") + " at " + schedule.clock + " · " + schedule.zone)
                }
            }
        case .watch(let watch):
            hint(interval(watch.minutes))
            if let checked = watch.checked { hint("Last checked " + time(checked)) }
            if !watch.summary.isEmpty { hint(watch.summary) }
            if let error = watch.error, !error.isEmpty { hint(error) }
        }
    }

    private struct Command {
        let name: String
        let arguments: [String: JSONValue]
        let success: String
    }

    @ViewBuilder
    private func actions(_ item: PackRoutines.Item) -> some View {
        switch item {
        case .preset(let key, let schedule, let runs):
            if let schedule {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { presetActions(key, schedule: schedule, checking: item.section == .working) }
                    VStack(alignment: .leading, spacing: 6) { presetActions(key, schedule: schedule, checking: item.section == .working) }
                }
                if let thread = snapshot.flatMap({ personalThreads(in: $0)[schedule.member] }),
                   let destination = chat(thread.id), runs.isEmpty {
                    open(destination)
                }
            }
        case .chat(let item):
            if item.watchTitle != nil {
                if let destination = chat(item.thread) { open(destination) }
                if canManage && ["watching", "scheduled"].contains(item.status) && !confirmsStop {
                    actionButton("Check now", symbol: "arrow.clockwise") {
                        perform(Command(name: "workWatchCheckNow", arguments: ["id": .string(item.id), "thread": .string(item.thread)],
                                        success: "Check requested"))
                    }
                    .disabled(busy || unavailable || paused)
                }
                if canManage && ["watching", "scheduled", "finishing"].contains(item.status) {
                    stop(action: Command(name: "chatRoutineStop", arguments: ["id": .string(item.id)], success: "Watch stopped"),
                         label: "Stop watch", consequence: "Wolfpack will stop checking this watch.")
                }
            } else {
                if let destination = chat(item.thread, result: .chatRoutine(id: item.id)) {
                    open(destination, resultLabel: "Last posted reply")
                }
                if canManage && ["scheduled", "finishing"].contains(item.status) {
                    stop(action: Command(name: "chatRoutineStop", arguments: ["id": .string(item.id)], success: "Routine stopped"),
                         label: "Stop routine", consequence: "Future occurrences and any unfinished runs of this routine will stop.")
                }
            }
        case .watch(let watch):
            if let destination = chat(watch.thread) { open(destination) }
            if let url = URL(string: watch.url), LibraryDocumentRoute.webLink(url), url.scheme == "https", url.host == "github.com" {
                Link(destination: url) {
                    actionLabel("Open on GitHub", symbol: "arrow.up.right")
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
            }
            if canManage && watch.status == "watching" && !confirmsStop {
                actionButton("Check now", symbol: "arrow.clockwise") {
                    perform(Command(name: "watchCheck", arguments: ["id": .string(watch.id)], success: "Check requested"))
                }
                .disabled(busy || unavailable || paused)
            }
            if canManage && ["watching", "paused"].contains(watch.status) {
                stop(action: Command(name: "watchStop", arguments: ["id": .string(watch.id)], success: "Watch stopped"),
                     label: "Stop watch", consequence: "Wolfpack will stop checking this GitHub item.")
            }
        }
    }

    @ViewBuilder
    private func presetActions(_ key: String, schedule: PackRoutines.Preset.Schedule, checking: Bool) -> some View {
        if canManage {
            actionButton("Run now", symbol: "play") {
                let request = runRequests[key] ?? UUID().uuidString
                runRequests[key] = request
                perform(Command(name: "routineRun", arguments: ["routine": .string(key), "request": .string(request)],
                                success: "Check requested"), runKey: key)
            }
            .disabled(busy || unavailable || paused || checking || schedule.available != 1)
            actionButton(schedule.enabled == 1 ? "Pause" : "Resume", symbol: schedule.enabled == 1 ? "pause" : "play") {
                let pause = schedule.enabled == 1
                perform(Command(name: "routinePause", arguments: ["routine": .string(key), "paused": .bool(pause)],
                                success: pause ? "Routine paused" : "Routine resumed"))
            }
            .disabled(busy || unavailable || (schedule.enabled != 1 && schedule.available != 1))
        }
    }

    @ViewBuilder
    private func stop(action: Command, label: String, consequence: String) -> some View {
        if confirmsStop {
            VStack(alignment: .leading, spacing: 6) {
                hint(consequence)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { stopButtons(label, action: action) }
                    VStack(alignment: .leading, spacing: 6) { stopButtons(label, action: action) }
                }
            }
        } else {
            actionButton(label, symbol: nil) { confirmsStop = true }
                .disabled(busy || unavailable)
        }
    }

    @ViewBuilder
    private func stopButtons(_ label: String, action: Command) -> some View {
        actionButton("Keep it", symbol: nil) { confirmsStop = false }
            .disabled(busy)
        actionButton(label, symbol: nil) { perform(action) }
            .disabled(busy || unavailable)
            .accessibilityIdentifier("confirm-stop-routine")
    }

    private func perform(_ command: Command, runKey: String? = nil) {
        guard canManage, !busy, !unavailable else { return }
        actionInFlight = true
        actionError = nil
        notice = nil
        Task {
            defer { actionInFlight = false }
            do {
                var arguments = command.arguments
                arguments["pack"] = .string(pack)
                _ = try await client.command(command.name, arguments, timeout: 12)
                if let runKey { runRequests.removeValue(forKey: runKey) }
                notice = command.success
                confirmsStop = false
                refreshAfterAction()
            } catch WolfpackError.signedOut {
                await signedOut()
            } catch {
                actionError = error.localizedDescription
                refreshAfterAction()
            }
        }
    }

    private func scheduleTask(member: String, instruction: String, everyMinutes: Int, firstAt: Date) async throws {
        do {
            let routine = try await client.scheduleTask(pack: pack, member: member, instruction: instruction,
                                                        everyMinutes: everyMinutes, firstAt: firstAt)
            let item = PackRoutines.Item.chat(routine)
            justScheduled = item
            selected = item.id
            notice = "Task scheduled"
            actionError = nil
            confirmsStop = false
            showingSchedule = false
            refreshAfterAction()
        } catch WolfpackError.signedOut {
            await signedOut()
        }
    }

    private func refreshAfterAction() {
        refreshingAfterAction = true
        attempt += 1
    }

    private func chat(_ thread: String, result: PackRoutines.Result? = nil) -> PackRoutines.ChatDestination? {
        snapshot.flatMap { PackRoutines.chat(in: $0, thread: thread, result: result) }
    }

    private func open(_ destination: PackRoutines.ChatDestination, resultLabel: String = "Open result") -> some View {
        actionButton(destination.entry == nil ? "Open chat" : resultLabel, symbol: "arrow.up.right") {
            openChat(destination)
        }
    }

    private func avatar(_ item: PackRoutines.Item) -> some View {
        Group {
            if let member = members.first(where: { $0.name == item.name }) {
                WolfpackFace(color: member.color, glasses: member.glasses)
            } else {
                Image(systemName: "clock.arrow.circlepath").foregroundStyle(palette.accent)
            }
        }
        .frame(width: 28, height: 28)
        .accessibilityHidden(true)
    }

    private func category(_ item: PackRoutines.Item) -> String {
        switch item {
        case .preset: "Preset check"
        case .chat: "Chat routine"
        case .watch: "GitHub watch"
        }
    }

    private func subtitle(_ item: PackRoutines.Item) -> String {
        let caption: String
        if let next = item.nextAt, item.section == .scheduled {
            caption = paused ? "Pack paused" : "Next " + time(next)
        } else {
            caption = PackRoutines.statusLabel(item.status)
        }
        return [item.name, caption].compactMap { $0 }.joined(separator: " · ")
    }

    private func time(_ milliseconds: Double) -> String {
        Date(timeIntervalSince1970: milliseconds / 1000).formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    private func interval(_ minutes: Int) -> String {
        if minutes == 1440 { return "Daily" }
        if minutes == 10080 { return "Weekly" }
        if minutes > 10080 && minutes % 10080 == 0 { return "Every \(minutes / 10080) weeks" }
        if minutes >= 1440 && minutes % 1440 == 0 { return "Every \(minutes / 1440) days" }
        if minutes == 60 { return "Hourly" }
        if minutes >= 60 && minutes % 60 == 0 { return "Every \(minutes / 60) hours" }
        return minutes == 1 ? "Every minute" : "Every \(minutes) minutes"
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func actionButton(_ title: String, symbol: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            actionLabel(title, symbol: symbol)
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    private func actionLabel(_ title: String, symbol: String?) -> some View {
        HStack(spacing: 6) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(title)
        }
        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(palette.canvas, in: Capsule())
        .overlay { Capsule().strokeBorder(palette.line) }
        .contentShape(Capsule())
    }
}

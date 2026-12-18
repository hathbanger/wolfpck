import SwiftUI
import WolfpackUI

struct ScheduleTaskView: View {
    let agents: [WolfpackMember]
    let palette: WolfpackPalette
    let connected: Bool
    let cancel: () -> Void
    let save: (String, String, Int, Date) async throws -> Void

    @State private var member: String?
    @State private var instruction = ""
    @State private var count = 1
    @State private var unit: Unit = .days
    @State private var firstAt = Date(timeIntervalSince1970: ceil(Date().timeIntervalSince1970 / 60) * 60 + 3600)
    @State private var saving = false
    @State private var error: String?
    @FocusState private var editingInstruction: Bool

    private enum Unit: String, CaseIterable {
        case hours, days, weeks

        var minutes: Int {
            switch self {
            case .hours: 60
            case .days: 1440
            case .weeks: 10080
            }
        }

        var limit: Int { 40320 / minutes }
        var singular: String { String(rawValue.dropLast()) }
    }

    private var agent: WolfpackMember? {
        if let member { return agents.first { $0.id == member } }
        return agents.count == 1 ? agents.first : nil
    }

    private var task: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tooLong: Bool { task.utf16.count > 2000 }
    private var buttonTitle: String { agent.map { "Schedule for \($0.name)" } ?? "Schedule task" }
    private var zone: TimeZone { .autoupdatingCurrent }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Button(action: cancel) {
                Label("All routines", systemImage: "chevron.left")
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .foregroundStyle(palette.accent)
            .disabled(saving)

            title("Schedule a task", size: 23, style: .title2)

            VStack(alignment: .leading, spacing: 12) {
                agentPicker
                Rectangle().fill(palette.line).frame(height: 1)
                HStack {
                    title("What should they do?")
                    Spacer(minLength: 8)
                    if editingInstruction {
                        Button("Done") { editingInstruction = false }
                            .buttonStyle(.plain)
                            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            .foregroundStyle(palette.accent)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("schedule-task-done-typing")
                    }
                }
                TextField("Summarize yesterday’s merged PRs and flag any open risks.",
                          text: $instruction, axis: .vertical)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .lineLimit(3...7)
                    .focused($editingInstruction)
                    .accessibilityLabel("Task instructions")
                    .accessibilityIdentifier("schedule-task-instructions")
                if tooLong { hint("Keep instructions to 2,000 characters.") }
            }
            .modifier(Card(palette: palette))
            .disabled(saving)

            VStack(alignment: .leading, spacing: 12) {
                title("Repeat every")
                cadence
                Rectangle().fill(palette.line).frame(height: 1)
                VStack(alignment: .leading, spacing: 5) {
                    title("First run")
                    DatePicker("First run", selection: $firstAt, in: Date.now...)
                        .labelsHidden()
                        .environment(\.timeZone, zone)
                        .environment(\.colorScheme, palette.dark ? .dark : .light)
                        .accessibilityIdentifier("schedule-task-first-run")
                    hint(zone.abbreviation(for: firstAt) ?? zone.identifier)
                }
            }
            .modifier(Card(palette: palette))
            .disabled(saving)

            Button(action: submit) {
                Text(saving ? "Scheduling…" : buttonTitle)
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .padding(.horizontal, 12)
                    .foregroundStyle(palette.canvas)
                    .background(palette.ink, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(saving || !connected || agent == nil || task.isEmpty || tooLong)
            .opacity(connected && agent != nil && !task.isEmpty && !tooLong ? 1 : 0.55)
            .accessibilityIdentifier("submit-schedule-task")
            if !connected { hint("Reconnect to schedule this task.") }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.accent)
                    .accessibilityIdentifier("schedule-task-error")
            }
        }
        .tint(palette.accent)
    }

    private var agentPicker: some View {
        Menu {
            ForEach(agents) { wolf in
                Button {
                    member = wolf.id
                    editingInstruction = false
                } label: {
                    if wolf.id == agent?.id { Label(wolf.name, systemImage: "checkmark") }
                    else { Text(wolf.name) }
                }
            }
        } label: {
            HStack(spacing: 8) {
                if let agent {
                    WolfpackFace(color: agent.color, glasses: agent.glasses)
                        .frame(width: 26, height: 26)
                        .accessibilityHidden(true)
                }
                title(agent?.name ?? "Choose an agent")
                Spacer()
                Image(systemName: "chevron.down").font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(palette.quiet)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Agent")
        .accessibilityValue(agent?.name ?? "Choose an agent")
        .accessibilityIdentifier("schedule-task-agent")
    }

    private var cadence: some View {
        HStack(spacing: 5) {
            cadenceButton("Decrease interval", symbol: "minus") {
                editingInstruction = false
                count -= 1
            }
                .disabled(count == 1)
            Text(count, format: .number)
                .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                .monospacedDigit()
                .frame(minWidth: 26)
                .accessibilityIdentifier("schedule-task-repeat-count")
            cadenceButton("Increase interval", symbol: "plus") {
                editingInstruction = false
                count += 1
            }
                .disabled(count == unit.limit)
            Spacer(minLength: 4)
            Menu {
                ForEach(Unit.allCases, id: \.self) { option in
                    Button(option.rawValue.capitalized) {
                        unit = option
                        count = min(count, option.limit)
                        editingInstruction = false
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Text(count == 1 ? unit.singular : unit.rawValue)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("schedule-task-repeat-unit")
        }
    }

    private func cadenceButton(_ name: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .frame(width: 34, height: 34)
                .background(palette.canvas, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(name)
    }

    private func submit() {
        guard let agent, connected, !task.isEmpty, !tooLong, !saving else { return }
        guard firstAt > .now else {
            error = "Choose a first run in the future."
            return
        }
        let instruction = task
        let minutes = count * unit.minutes
        let date = firstAt
        editingInstruction = false
        error = nil
        saving = true
        Task {
            defer { saving = false }
            do { try await save(agent.id, instruction, minutes, date) }
            catch { self.error = error.localizedDescription }
        }
    }

    private func title(_ text: String, size: CGFloat = 15, style: Font.TextStyle = .body) -> some View {
        Text(text).font(WolfpackType.font(size, relativeTo: style, weight: .semibold))
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private struct Card: ViewModifier {
        let palette: WolfpackPalette

        func body(content: Content) -> some View {
            content.padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 15))
                .overlay { RoundedRectangle(cornerRadius: 15).strokeBorder(palette.line).allowsHitTesting(false) }
        }
    }
}

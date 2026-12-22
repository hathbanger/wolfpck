import SwiftUI
import WolfpackKit

enum AssignmentTone: Equatable {
    case working, waiting, input, attention, review

    init(_ item: WolfpackChatWorkItem) {
        if item.failure != nil && item.progress?.status != .working {
            self = .attention
            return
        }
        switch item.progress?.status {
        case .working, .stopping: self = .working
        case .needsInput: self = .input
        case .inReview: self = .review
        default: self = .waiting
        }
    }

    func color(_ palette: WolfpackPalette) -> Color {
        switch self {
        case .working: palette.accent
        case .input: Color(red: 0.95, green: 0.71, blue: 0.33)
        case .attention: Color(red: 0.93, green: 0.45, blue: 0.40)
        case .review: Color(red: 0.55, green: 0.78, blue: 0.56)
        case .waiting: palette.quiet.opacity(0.55)
        }
    }

    func label(_ item: WolfpackChatWorkItem) -> String {
        self == .attention ? "Needs attention" : item.progress?.status.label ?? "Queued"
    }
}

/// Keep only the inputs that affect the header. Each card still reads its live work item.
@MainActor final class AssignmentSummaryCache {
    struct Summary {
        let ids: [String]
        let title: String
        let label: String
        let hasWorking: Bool
        let tones: [AssignmentTone]
        let pulsing: Int
    }

    private struct Input: Equatable {
        let id: String
        let status: WolfpackProgress.Status?
        let failed: Bool

        init(_ item: WolfpackChatWorkItem) {
            id = item.id
            status = item.progress?.status
            failed = item.failure != nil
        }
    }

    private var inputs: [Input] = []
    private var saved: Summary?

    func summary(for work: [WolfpackChatWorkItem]) -> Summary {
        if let saved, inputs.count == work.count,
           work.indices.allSatisfy({ inputs[$0] == Input(work[$0]) }) { return saved }

        inputs.removeAll(keepingCapacity: true)
        var counts: [WolfpackProgress.Status: Int] = [:]
        var colors: [AssignmentTone: Int] = [:]
        var failures = 0
        for item in work {
            let input = Input(item)
            inputs.append(input)
            if let status = input.status { counts[status, default: 0] += 1 }
            if input.failed { failures += 1 }
            colors[AssignmentTone(item), default: 0] += 1
        }
        let statuses: [WolfpackProgress.Status] = [.working, .queued, .waitingForTeammate, .needsInput, .inReview, .paused, .stopping]
        var labels = statuses.compactMap { status in
            counts[status].map { "\($0) " + status.label.lowercased() }
        }
        if failures > 0 { labels.append(failures == 1 ? "1 needs attention" : "\(failures) need attention") }
        let title = work.isEmpty ? "Work history" : "\(work.count) " + (work.count == 1 ? "assignment" : "assignments")
        let order: [AssignmentTone] = [.working, .review, .waiting, .input, .attention]
        let summary = Summary(ids: inputs.map(\.id), title: title,
                              label: labels.isEmpty ? title : title + " · " + labels.joined(separator: ", "),
                              hasWorking: counts[.working] != nil,
                              tones: order.flatMap { repeatElement($0, count: colors[$0, default: 0]) },
                              pulsing: colors[.working, default: 0])
        saved = summary
        return summary
    }
}

struct AssignmentPulse: View {
    let tones: [AssignmentTone]
    let working: Int
    let palette: WolfpackPalette

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var glow = false

    var body: some View {
        HStack(spacing: 3) {
            ForEach(tones.indices, id: \.self) { index in
                let tone = tones[index]
                Capsule()
                    .fill(tone.color(palette))
                    .opacity(tone == .working && !reduceMotion ? (glow ? 1 : 0.35) : 1)
                    .frame(height: 3)
            }
        }
        .frame(maxWidth: .infinity)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: glow)
        .onAppear { glow = working > 0 }
        .onChange(of: working) { _, count in glow = count > 0 }
        .accessibilityElement()
        .accessibilityLabel(working == 0 ? "Nothing running" : "\(working) of \(tones.count) running")
    }
}

struct AssignmentStack<Card: View>: View {
    let ids: [String]
    let position: AssignmentDeckPosition
    let palette: WolfpackPalette
    let select: (String) -> Void
    let card: (AssignmentDeckPosition, Binding<Bool>) -> Card

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat = 0
    @State private var browsingLocked = false

    var body: some View {
        card(position, $browsingLocked)
            .rotationEffect(.degrees(Double(offset / 32)), anchor: .bottom)
            .offset(x: offset)
            .background {
                if position.count > 2 { backingCard(depth: 2) }
                if position.count > 1 { backingCard(depth: 1) }
                // Only the front card takes touches or participates in VoiceOver.
                if offset != 0, let id = offset > 0 ? position.previous : position.next,
                   let behind = AssignmentDeckPosition(ids, selected: id) {
                    card(behind, .constant(false))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                        .scaleEffect(0.96, anchor: .bottom)
                }
            }
            .contentShape(Rectangle())
            .modifier(pan(movingRight: true))
            .modifier(pan(movingRight: false))
            .padding(.bottom, position.count > 1 ? 24 : 12)
    }

    private func backingCard(depth: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 18)
            .fill(palette.surface)
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line) }
            .padding(.horizontal, depth * 10)
            .offset(y: depth * 6)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private func pan(movingRight: Bool) -> LegacyChatPan {
        LegacyChatPan(enabled: position.count > 1 && !browsingLocked,
                      start: .interior, movesRight: movingRight) { distance in
            guard !reduceMotion else { return }
            if distance == 0 {
                withAnimation(.snappy(duration: 0.2)) { offset = 0 }
            } else {
                let canMove = movingRight ? position.previous != nil : position.next != nil
                offset = (movingRight ? distance : -distance) * (canMove ? 1 : 0.15)
            }
        } ended: { distance, velocity in
            if let id = position.destination(movingRight: movingRight, distance: distance, velocity: velocity) {
                select(id)
            }
        }
    }
}

struct AssignmentCard: View {
    let item: WolfpackChatWorkItem
    let question: WolfpackChatQuestion?
    let palette: WolfpackPalette
    let position: AssignmentDeckPosition
    let select: (String) -> Void
    @Binding var browsingLocked: Bool
    @Binding var handedOffAssignments: Set<String>
    let answer: ((WolfpackChatQuestion, String) async throws -> Void)?
    let recover: ((WolfpackChatFailure.Recovery) async throws -> Void)?
    let handOff: ((String, String?) async throws -> Void)?
    let open: (() -> Void)?
    let instructionControl: AnyView?

    @State private var pending: String?
    @State private var showsDetails = false
    @State private var composing = false
    @State private var note = ""
    @State private var error: String?
    @FocusState private var noteFocused: Bool

    private var tone: AssignmentTone { AssignmentTone(item) }
    private var handedOff: Bool { handedOffAssignments.contains(item.id) }
    private var failure: WolfpackChatFailure? {
        if case .failure(let failure) = item.failure?.content { return failure }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 0) {
                status
                Spacer(minLength: 4)
                if position.count > 1 {
                    navigationButton(right: false)
                    Text("\(position.index + 1) / \(position.count)")
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(palette.quiet)
                        .accessibilityLabel("Assignment \(position.index + 1) of \(position.count)")
                    navigationButton(right: true)
                }
            }
            .frame(height: 44)
            .padding(.trailing, -10)
            preview
            if handedOff {
                Label("Workshop has it. You’ll hear back here.", systemImage: "checkmark.seal.fill")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
            } else {
                choices(compact: true)
            }
            footer
        }
        .padding(.vertical, 6)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity)
        .frame(height: 254)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .background {
            RoundedRectangle(cornerRadius: 18)
                .fill(palette.surface)
                .overlay(alignment: .topLeading) {
                    RadialGradient(colors: [tone.color(palette).opacity(palette.dark ? 0.16 : 0.10), .clear],
                                   center: .topLeading, startRadius: 0, endRadius: 220)
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                        .allowsHitTesting(false)
                }
        }
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line).allowsHitTesting(false) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assignment-card-" + item.id)
        .onChange(of: showsDetails || pending != nil) { _, value in browsingLocked = value }
        .sheet(isPresented: $showsDetails, onDismiss: { composing = false }) { detailSheet }
    }

    private func navigationButton(right: Bool) -> some View {
        let id = right ? position.next : position.previous
        return Button {
            if let id { select(id) }
        } label: {
            Image(systemName: right ? "chevron.right" : "chevron.left")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(id == nil ? palette.quiet.opacity(0.35) : palette.accent)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(right ? "Next assignment" : "Previous assignment")
        .disabled(id == nil || pending != nil)
    }

    private var status: some View {
        HStack(spacing: 6) {
            Circle().fill(tone.color(palette)).frame(width: 7, height: 7)
            Text(tone.label(item).uppercased())
                .font(WolfpackType.font(11, relativeTo: .caption2, weight: .semibold))
                .tracking(0.8)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .foregroundStyle(tone.color(palette))
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(tone.color(palette).opacity(0.13), in: Capsule())
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(item.title)
                .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                .foregroundStyle(palette.ink)
                .lineLimit(2)
                .layoutPriority(1)
            if let error {
                Text(error).foregroundStyle(AssignmentTone.attention.color(palette))
            } else if let question {
                Text(question.text).foregroundStyle(palette.ink).layoutPriority(0.5)
                if let context = question.context, !context.isEmpty {
                    markdown(context)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .lineLimit(2)
                }
            } else if let failure {
                Text([failure.title, failure.detail].compactMap { $0 }.joined(separator: " · "))
            } else if let progress = item.progress {
                ActivityLine(progress: progress, palette: palette)
            }
        }
        .font(WolfpackType.font(15, relativeTo: .subheadline))
        .foregroundStyle(palette.quiet)
        .lineLimit(3)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .contentShape(Rectangle())
        .onTapGesture { showsDetails = true }
    }

    private var detailSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if composing {
                        Text(item.title).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                        handOffComposer
                    } else {
                        HStack {
                            status
                            Spacer()
                            if let started = item.progress?.startedAt {
                                Text(started, style: .relative).foregroundStyle(palette.quiet)
                            }
                        }
                        Text(item.title).font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                        details
                        if !handedOff { choices(compact: false) }
                    }
                    if let error { Text(error).foregroundStyle(AssignmentTone.attention.color(palette)) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .background(palette.canvas)
            .foregroundStyle(palette.ink)
            .navigationTitle(composing ? "Hand off to Workshop" : "Assignment details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(composing ? "Not now" : "Done") { showsDetails = false }.disabled(pending != nil)
                }
            }
        }
        .interactiveDismissDisabled(pending != nil)
        .onAppear { noteFocused = composing }
    }

    @ViewBuilder private var details: some View {
        if let question {
            VStack(alignment: .leading, spacing: 6) {
                Text(question.text)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let context = question.context, !context.isEmpty {
                    markdown(context)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else if let failure {
            VStack(alignment: .leading, spacing: 6) {
                Text(failure.title)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail = failure.detail {
                    markdown(detail)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else if let progress = item.progress {
            ActivityLine(progress: progress, palette: palette)
                .font(WolfpackType.font(14, relativeTo: .subheadline))
        }
    }

    @ViewBuilder private func choices(compact: Bool) -> some View {
        if let question, let answer, !question.answers.isEmpty, question.recordedAnswer == nil {
            let buttons = ForEach(question.answers.indices, id: \.self) { index in
                choice(question.answerLabels[index], primary: index == 0, key: "answer-\(index)", compact: compact) {
                    try await answer(question, question.answers[index])
                }
            }
            if compact {
                ViewThatFits(in: .horizontal) {
                    if question.answers.count <= 3 && !question.answerLabels.contains(where: { $0.contains(where: \.isNewline) }) {
                        HStack(spacing: 6) { buttons }
                    }
                    Button { showsDetails = true } label: {
                        Text("Review answers")
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            .foregroundStyle(palette.canvas)
                            .frame(maxWidth: .infinity, minHeight: 46)
                            .background(palette.accent, in: RoundedRectangle(cornerRadius: 13))
                    }
                    .buttonStyle(AssignmentPressStyle())
                }
            } else {
                VStack(spacing: 8) { buttons }
            }
        } else if let recovery = failure?.recovery, let recover {
            choice(recovery.title, primary: true, key: "recover") { try await recover(recovery) }
        }
    }

    private var footer: some View {
        HStack(spacing: 10) {
            Button("Details") { showsDetails = true }
                .frame(minHeight: 44)
                .accessibilityLabel("Assignment details")
            if let open {
                Button(action: open) {
                    Image(systemName: "arrow.up.right")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Open")
                .accessibilityIdentifier("assignment-open-" + item.id)
            }
            if let instructionControl { instructionControl }
            Spacer(minLength: 0)
            if !handedOff, handOff != nil, item.taskID != nil, tone == .input || tone == .attention {
                Button {
                    guard !showsDetails else { return }
                    perform("handoff") { try await sendToWorkshop(note: nil) }
                } label: {
                    ViewThatFits(in: .horizontal) {
                        Label("Hand off to Workshop", systemImage: "arrow.triangle.turn.up.right.diamond")
                        Label("Workshop", systemImage: "arrow.triangle.turn.up.right.diamond")
                        Image(systemName: "arrow.triangle.turn.up.right.diamond")
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: 40)
                    .background(palette.canvas, in: Capsule())
                    .overlay { Capsule().strokeBorder(palette.line) }
                    .opacity(pending == "handoff" ? 0 : 1)
                    .overlay {
                        if pending == "handoff" { ProgressView().controlSize(.small) }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(WorkshopPressStyle(hold: composeHandoff))
                .foregroundStyle(palette.ink)
                .accessibilityLabel("Hand off to Workshop")
                .accessibilityHint("Sends immediately. Touch and hold to add a note.")
                .accessibilityValue(pending == "handoff" ? "Sending" : "")
                .accessibilityAction(named: "Hand off with a note", composeHandoff)
                .accessibilityIdentifier("assignment-handoff-" + item.id)
            }
        }
        .buttonStyle(.plain)
        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
        .foregroundStyle(palette.quiet)
        .disabled(pending != nil)
    }

    private func composeHandoff() {
        guard pending == nil, !handedOff, !showsDetails else { return }
        composing = true
        showsDetails = true
    }

    private func sendToWorkshop(note: String?) async throws {
        guard !handedOff, let task = item.taskID, let handOff else { return }
        try await handOff(task, note)
        handedOffAssignments.insert(item.id)
    }

    private var handOffComposer: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Workshop takes it from here, sorts it out and tells you what changed. It also goes on the agent’s therapy list.")
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
                .fixedSize(horizontal: false, vertical: true)
            TextField("Anything Workshop should know? (optional)", text: $note, axis: .vertical)
                .lineLimit(1...4)
                .focused($noteFocused)
                .font(WolfpackType.font(15, relativeTo: .body))
                .padding(12)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line) }
            choice("Send to Workshop", primary: true, key: "handoff") {
                let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
                try await sendToWorkshop(note: text.isEmpty ? nil : text)
            }
        }
    }

    private func perform(_ key: String, run: @escaping () async throws -> Void) {
        guard pending == nil else { return }
        pending = key
        error = nil
        Task {
            defer { pending = nil }
            do {
                try await run()
                showsDetails = false
            } catch { self.error = error.localizedDescription }
        }
    }

    private func choice(_ title: String, primary: Bool, key: String, compact: Bool = false,
                        run: @escaping () async throws -> Void) -> some View {
        let busy = pending == key
        return Button {
            perform(key, run: run)
        } label: {
            HStack(spacing: 10) {
                Text(title)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: compact, vertical: true)
                if !compact { Spacer(minLength: 8) }
                if busy {
                    ProgressView().controlSize(.small).tint(primary ? palette.canvas : palette.accent)
                } else if !compact {
                    Image(systemName: "arrow.right").font(.system(size: 13, weight: .semibold))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 46, alignment: compact ? .center : .leading)
            .background(primary ? palette.accent : palette.canvas, in: RoundedRectangle(cornerRadius: 13))
            .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(primary ? .clear : palette.line) }
            .contentShape(RoundedRectangle(cornerRadius: 13))
        }
        .buttonStyle(AssignmentPressStyle())
        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
        .foregroundStyle(primary ? palette.canvas : palette.ink)
        .disabled(pending != nil && !busy)
        .accessibilityValue(busy ? "Sending" : "")
    }

    private func markdown(_ text: String) -> Text {
        Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
             ?? AttributedString(text))
    }
}

/// A hold owns the touch through release. A drag must fail both gestures so
/// the deck can change cards without handing off either assignment.
private struct WorkshopPressStyle: PrimitiveButtonStyle {
    let hold: () -> Void

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .gesture(LongPressGesture().exclusively(before: TapGesture()).onEnded { result in
                switch result {
                case .first: hold()
                case .second: configuration.trigger()
                }
            })
            .accessibilityAction { configuration.trigger() }
    }
}

private struct AssignmentPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.88 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

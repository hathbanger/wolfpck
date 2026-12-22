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

/// Keep motion local to the front card. Neither a drag nor its spring rebuilds
/// the transcript, the entire deck or another copy of the active controls.
private struct AssignmentSwipe: ViewModifier {
    let count: Int
    let palette: WolfpackPalette
    let left: DeckAction?
    let canHandOff: Bool
    let locked: Bool
    let send: (DeckAction) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat = 0
    @State private var leaving = false
    @State private var visible = false

    func body(content: Content) -> some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            content
                .rotationEffect(.degrees(reduceMotion ? 0 : Double(offset / 38)), anchor: .bottom)
                .offset(x: reduceMotion ? 0 : offset)
                .background {
                    if count > 2 { backingCard(depth: 2) }
                    if count > 1 { backingCard(depth: 1) }
                    if !reduceMotion, let action = revealed {
                        cue(action, width: width)
                    }
                }
                .overlay {
                    if reduceMotion, let action = revealed {
                        Text(action.title)
                            .font(.subheadline.bold())
                            .padding(.horizontal, 15).padding(.vertical, 9)
                            .foregroundStyle(palette.canvas)
                            .background(action == .workshop ? palette.accent : AssignmentTone.attention.color(palette), in: Capsule())
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .contentShape(Rectangle())
                .allowsHitTesting(!leaving)
                .modifier(pan(right: true, width: width))
                .modifier(pan(right: false, width: width))
        }
        .frame(height: 254)
        .padding(.bottom, count > 1 ? 24 : 12)
        .onAppear { visible = true }
        .onDisappear { visible = false }
    }

    private var revealed: DeckAction? {
        if offset < 0 { return left }
        return offset > 0 && canHandOff ? .workshop : nil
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

    private func cue(_ action: DeckAction, width: CGFloat) -> some View {
        let right = action == .workshop
        let color = right ? palette.accent : AssignmentTone.attention.color(palette)
        let armed = AssignmentDeckPosition.commits(distance: abs(offset), velocity: 0, width: width)
        return VStack(spacing: 5) {
            Image(systemName: right ? "arrow.triangle.turn.up.right.diamond.fill" : "xmark.circle.fill")
                .font(.title2)
            Text(action.title).font(.caption.bold())
        }
        .foregroundStyle(color)
        .frame(width: 92)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: right ? .leading : .trailing)
        .background(color.opacity(armed ? 0.21 : 0.09), in: RoundedRectangle(cornerRadius: 18))
        .opacity(armed ? 1 : 0.65)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }

    private func pan(right: Bool, width: CGFloat) -> LegacyChatPan {
        let action: DeckAction? = right ? (canHandOff ? .workshop : nil) : left
        let sign: CGFloat = right ? 1 : -1
        return LegacyChatPan(enabled: !locked && !leaving, start: .interior, movesRight: right) { distance in
            if distance == 0 {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) { offset = 0 }
            } else {
                offset = sign * (action == nil ? min(24, distance * 0.14) : distance)
            }
        } ended: { distance, velocity in
            guard let action, !leaving, !locked,
                  AssignmentDeckPosition.commits(distance: distance, velocity: velocity, width: width) else { return }
            leaving = true
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                offset = sign * width * 1.2
            } completion: {
                guard visible else { return }
                send(action)
                leaving = false
                offset = 0
            }
        }
    }
}

struct AssignmentCard: View {
    let item: WolfpackChatWorkItem
    let question: WolfpackChatQuestion?
    let approval: WolfpackAssignmentApproval?
    let palette: WolfpackPalette
    let position: AssignmentDeckPosition
    let select: (String) -> Void
    let outbox: AssignmentOutbox
    let answer: ((WolfpackChatQuestion, String) async throws -> Void)?
    let recover: ((WolfpackChatFailure.Recovery) async throws -> Void)?
    let handOff: ((WorkshopAttempt, String?) async throws -> Void)?
    let stop: ((String, AssignmentStop) async throws -> Void)?
    let stopQuestion: ((WolfpackChatQuestion) async throws -> Void)?
    let decide: ((String, WolfpackAssignmentApproval.Decision) async throws -> Void)?
    let open: (() -> Void)?
    let instructionControl: AnyView?

    @State private var pending: String?
    @State private var showsDetails = false
    @State private var composing = false
    @State private var note = ""
    @State private var error: String?
    @FocusState private var noteFocused: Bool

    private var tone: AssignmentTone { AssignmentTone(item) }
    private var canHandOff: Bool {
        item.workshop != nil && handOff != nil && approval == nil &&
            (tone == .attention || tone == .input) && question?.recordedAnswer == nil
    }
    private var left: DeckAction? {
        if let approval { return approval.state == .pending && decide != nil ? .deny : nil }
        if let question { return question.canStop && question.recordedAnswer == nil && stopQuestion != nil ? .cancel : nil }
        return item.stop != nil && stop != nil ? .cancel : nil
    }
    private var failed: AssignmentOutbox.Failure? { outbox.failure(item.version) }
    private var retryAction: DeckAction? {
        guard let action = failed?.action else { return nil }
        if action == .workshop { return canHandOff ? action : nil }
        return left == action ? action : nil
    }

    private func dispatch(_ action: DeckAction) {
        guard pending == nil, !showsDetails else { return }
        let key = item.version
        switch action {
        case .workshop:
            guard canHandOff, let attempt = item.workshop, let handOff else { return }
            outbox.submit(action, for: key) { try await handOff(attempt, nil) }
        case .deny:
            guard left == action, let approval, let decide else { return }
            outbox.submit(action, for: key) { try await decide(approval.id, .deny) }
        case .cancel:
            guard left == action else { return }
            if let question, let stopQuestion {
                outbox.submit(action, for: key) { try await stopQuestion(question) }
            } else if let attempt = item.stop, let stop {
                outbox.submit(action, for: key) { try await stop(key.id, attempt) }
            }
        }
    }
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
            if let retryAction {
                Button { dispatch(retryAction) } label: {
                    Label(retryAction.retryTitle, systemImage: "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.accent.opacity(0.13), in: RoundedRectangle(cornerRadius: 13))
                }
                .foregroundStyle(palette.accent)
                .accessibilityIdentifier("assignment-retry-" + item.id)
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
        .background {
            Color.clear.contentShape(Rectangle()).onTapGesture(count: 2) { showsDetails = true }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assignment-card-" + item.id)
        .accessibilityAction(named: "Handle myself") { showsDetails = true }
        .accessibilityActions {
            if let left { Button(left.title) { dispatch(left) } }
            if canHandOff { Button("Hand off to Workshop") { dispatch(.workshop) } }
        }
        .modifier(AssignmentSwipe(count: position.count, palette: palette, left: left, canHandOff: canHandOff,
                                  locked: pending != nil || showsDetails, send: dispatch))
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
        let color = (failed == nil ? tone : .attention).color(palette)
        return HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(failed == nil ? tone.label(item).uppercased() : "ACTION FAILED")
                .font(WolfpackType.font(11, relativeTo: .caption2, weight: .semibold))
                .tracking(0.8)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .foregroundStyle(color)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(color.opacity(0.13), in: Capsule())
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(item.title)
                .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                .foregroundStyle(palette.ink)
                .lineLimit(2)
                .layoutPriority(1)
            if let message = error ?? failed?.message {
                Text(message).foregroundStyle(AssignmentTone.attention.color(palette))
            } else if let approval {
                Text(approval.question).foregroundStyle(palette.ink)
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
        .onTapGesture(count: 2) { showsDetails = true }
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
                        if question == nil && approval == nil { choices(compact: false) }
                        if let failed { Text(failed.message).foregroundStyle(AssignmentTone.attention.color(palette)) }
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
        if let approval {
            AssignmentApprovalCard(approval: approval, palette: palette, decide: decide, open: nil)
        } else if let question {
            QuestionCard(question: question, palette: palette, submit: answer, stop: stopQuestion)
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
            if canHandOff && failed?.action == .workshop {
                Button(action: composeHandoff) {
                    Label("Add a note", systemImage: "square.and.pencil")
                        .frame(minHeight: 44)
                }
                .accessibilityHint("Opens the Workshop note before you retry.")
            } else if canHandOff {
                Button {
                    dispatch(.workshop)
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
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(WorkshopPressStyle(hold: composeHandoff))
                .foregroundStyle(palette.ink)
                .accessibilityLabel("Hand off to Workshop")
                .accessibilityHint("Sends immediately. Touch and hold to add a note.")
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
        guard pending == nil, canHandOff, !showsDetails else { return }
        composing = true
        showsDetails = true
    }

    private func sendToWorkshop(note: String?) async throws {
        guard canHandOff, let attempt = item.workshop, let handOff else { return }
        try await handOff(attempt, note)
        outbox.confirm(item.version)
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

/// Dragging across the button belongs to the card. Only a tap or hold belongs to the button.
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

import SwiftUI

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

struct AssignmentPulse: View {
    let items: [WolfpackChatWorkItem]
    let palette: WolfpackPalette

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var glow = false

    var body: some View {
        let tones = items.map(AssignmentTone.init).sorted { rank($0) < rank($1) }
        let working = tones.filter { $0 == .working }.count
        HStack(spacing: 3) {
            ForEach(Array(tones.enumerated()), id: \.offset) { _, tone in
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

    private func rank(_ tone: AssignmentTone) -> Int {
        switch tone {
        case .working: 0
        case .review: 1
        case .waiting: 2
        case .input: 3
        case .attention: 4
        }
    }
}

struct AssignmentCard: View {
    let item: WolfpackChatWorkItem
    let question: WolfpackChatQuestion?
    let palette: WolfpackPalette
    let answer: ((WolfpackChatQuestion, String) async throws -> Void)?
    let recover: ((WolfpackChatFailure.Recovery) async throws -> Void)?
    let handOff: ((String, String?) async throws -> Void)?
    let open: (() -> Void)?
    let instructionControl: AnyView?

    @State private var pending: String?
    @State private var composing = false
    @State private var note = ""
    @State private var handedOff = false
    @State private var error: String?
    @FocusState private var noteFocused: Bool

    private var tone: AssignmentTone { AssignmentTone(item) }
    private var failure: WolfpackChatFailure? {
        if case .failure(let failure) = item.failure?.content { return failure }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            Text(item.title)
                .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                .foregroundStyle(palette.ink)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
            details
            if handedOff {
                Label("Workshop has it. You’ll hear back here.", systemImage: "checkmark.seal.fill")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            } else {
                choices
                footer
                if composing { handOffComposer.transition(.opacity.combined(with: .move(edge: .top))) }
            }
            if let error {
                Text(error)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(AssignmentTone.attention.color(palette))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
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
        .animation(.easeOut(duration: 0.22), value: composing)
        .animation(.easeOut(duration: 0.22), value: handedOff)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assignment-card-" + item.id)
    }

    private var header: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Circle().fill(tone.color(palette)).frame(width: 7, height: 7)
                Text(tone.label(item).uppercased())
                    .font(WolfpackType.font(11, relativeTo: .caption2, weight: .semibold))
                    .tracking(0.8)
            }
            .foregroundStyle(tone.color(palette))
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(tone.color(palette).opacity(0.13), in: Capsule())
            Spacer(minLength: 8)
            if tone != .working, let started = item.progress?.startedAt {
                Text(started, style: .relative)
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .monospacedDigit()
            }
        }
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
                        .lineLimit(5)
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
                        .lineLimit(5)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else if let progress = item.progress {
            ActivityLine(progress: progress, palette: palette)
                .font(WolfpackType.font(14, relativeTo: .subheadline))
        }
    }

    @ViewBuilder private var choices: some View {
        if let question, let answer, !question.answers.isEmpty, question.recordedAnswer == nil {
            VStack(spacing: 8) {
                ForEach(Array(zip(question.answers, question.answerLabels).prefix(3).enumerated()), id: \.offset) { index, pair in
                    choice(pair.1, primary: index == 0, key: "answer-\(index)") {
                        try await answer(question, pair.0)
                    }
                }
            }
        } else if let recovery = failure?.recovery, let recover {
            choice(recovery.title, primary: true, key: "recover") { try await recover(recovery) }
        }
    }

    private var footer: some View {
        HStack(spacing: 10) {
            if let open {
                Button(action: open) {
                    Label("Open", systemImage: "arrow.up.right")
                }
                .buttonStyle(.plain)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .medium))
                .foregroundStyle(palette.quiet)
                .frame(minHeight: 44)
                .accessibilityIdentifier("assignment-open-" + item.id)
            }
            if let instructionControl { instructionControl }
            Spacer(minLength: 0)
            if handOff != nil, item.taskID != nil, tone == .input || tone == .attention {
                Button {
                    composing.toggle()
                    noteFocused = composing
                } label: {
                    Label(composing ? "Not now" : "Hand off to Workshop", systemImage: composing ? "xmark" : "arrow.triangle.turn.up.right.diamond")
                        .padding(.horizontal, 14)
                        .frame(minHeight: 40)
                        .background(palette.canvas, in: Capsule())
                        .overlay { Capsule().strokeBorder(palette.line) }
                }
                .buttonStyle(.plain)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.ink)
                .disabled(pending != nil)
                .accessibilityIdentifier("assignment-handoff-" + item.id)
            }
        }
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
                guard let task = item.taskID, let handOff else { return }
                let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
                try await handOff(task, text.isEmpty ? nil : text)
                handedOff = true
                composing = false
            }
        }
    }

    private func choice(_ title: String, primary: Bool, key: String, run: @escaping () async throws -> Void) -> some View {
        let busy = pending == key
        return Button {
            guard pending == nil else { return }
            pending = key
            error = nil
            Task {
                defer { pending = nil }
                do { try await run() } catch { self.error = error.localizedDescription }
            }
        } label: {
            HStack(spacing: 10) {
                Text(title)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if busy {
                    ProgressView().controlSize(.small).tint(primary ? palette.canvas : palette.accent)
                } else {
                    Image(systemName: "arrow.right").font(.system(size: 13, weight: .semibold))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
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

private struct AssignmentPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.88 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

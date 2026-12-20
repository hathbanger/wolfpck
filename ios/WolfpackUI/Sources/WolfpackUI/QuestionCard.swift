import SwiftUI

public struct WolfpackChatQuestion: Equatable, Sendable {
    public let id: String
    public let version: Int
    public let text: String
    public let context: String?
    public let answers: [String]
    public let answerLabels: [String]
    public let nextStep: String?
    public let canStop: Bool
    public let packMessageBody: Bool
    public let recordedAnswer: String?

    public init(id: String, version: Int, text: String, context: String?, answers: [String],
                answerLabels: [String] = [], nextStep: String?, canStop: Bool = false,
                packMessageBody: Bool = false, recordedAnswer: String? = nil) {
        self.id = id
        self.version = version
        self.text = text
        self.context = context
        self.answers = answers
        self.answerLabels = answerLabels.count == answers.count ? answerLabels : answers
        self.nextStep = nextStep
        self.canStop = canStop
        self.packMessageBody = packMessageBody
        self.recordedAnswer = recordedAnswer
    }
}

struct QuestionCard: View {
    let question: WolfpackChatQuestion
    let palette: WolfpackPalette
    let submit: ((WolfpackChatQuestion, String) async throws -> Void)?
    let stop: ((WolfpackChatQuestion) async throws -> Void)?

    private enum Action: Equatable {
        case choice(Int), write, send, proceed, stop
    }

    private struct Request {
        let action: Action
        let title: String
        let answer: String? // nil is the existing stop action
    }

    @State private var draft = ""
    @State private var showsDraft = false
    @State private var inFlight: Request?
    @State private var failure: (request: Request, message: String)?
    @State private var stopped = false
    @FocusState private var editing: Bool

    private var resolution: String? {
        if question.recordedAnswer != nil { return "Answer recorded" }
        return stopped ? "Assignment stopped" : nil
    }

    private var draftAnswer: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(resolution ?? "Needs your answer",
                  systemImage: resolution == nil ? "questionmark.bubble" : "checkmark.circle")
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
            Text(question.text)
                .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let answer = question.recordedAnswer {
                Text(answer)
                    .foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            } else if resolution == nil {
                // The agent's context can contain the exact targets or consequences of a choice.
                if let context = question.context, !context.isEmpty { detail(context) }
                if submit != nil { answerControls }
                if stop != nil && question.canStop {
                    let title = question.packMessageBody ? "Cancel message" : "Stop assignment"
                    actionButton(title, symbol: "xmark.circle", action: .stop, secondary: true) {
                        perform(.init(action: .stop, title: title, answer: nil))
                    }
                }
                if let failure {
                    Text("Couldn’t confirm: \(failure.request.title). \(failure.message)")
                        .foregroundStyle(palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Retry") { perform(failure.request) }
                        .buttonStyle(ChatCardActionStyle(palette: palette, pending: false))
                        .foregroundStyle(palette.accent)
                        .accessibilityHint(failure.request.title)
                        .disabled(inFlight != nil)
                }
                if question.answers != question.answerLabels {
                    DisclosureGroup("Decision details") {
                        ForEach(Array(question.answers.enumerated()), id: \.offset) { index, answer in
                            detail(question.answerLabels[index] + ": " + answer)
                        }
                    }
                }
                if let nextStep = question.nextStep, !nextStep.isEmpty { detail(nextStep) }
            }
        }
        .font(WolfpackType.font(14, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .chatCardSurface(palette, maxWidth: 560)
        .onChange(of: showsDraft) { _, shown in editing = shown }
        .onChange(of: draft) { _, _ in
            if failure?.request.action == .send { failure = nil }
        }
    }

    private var answerControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(question.answers.enumerated()), id: \.offset) { index, answer in
                let title = question.answerLabels[index]
                actionButton(title, symbol: "arrow.right", action: .choice(index)) {
                    send(answer, title: title, action: .choice(index))
                }
            }
            if showsDraft || question.packMessageBody || question.answers.isEmpty {
                TextField(question.packMessageBody ? "Message to the Pack" : "Your answer", text: $draft, axis: .vertical)
                    .lineLimit(2...5)
                    .padding(10)
                    .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                    .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(palette.line).allowsHitTesting(false) }
                    .focused($editing)
                    .disabled(inFlight != nil)
                let title = question.packMessageBody ? "Send to Pack" : "Send answer"
                actionButton(title, symbol: "arrow.up", action: .send) {
                    send(draftAnswer, title: title, action: .send)
                }
                .disabled(draftAnswer.isEmpty || draftAnswer.utf16.count > 2000)
            } else {
                actionButton("Write a different answer", symbol: "pencil", action: .write, secondary: true) {
                    showsDraft = true
                }
            }
            if question.answers.isEmpty && question.canStop && !question.packMessageBody {
                let title = "Continue where possible"
                actionButton(title, symbol: "arrow.right", action: .proceed, secondary: true) {
                    send("Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.",
                         title: title, action: .proceed)
                }
            }
        }
    }

    private func actionButton(_ title: String, symbol: String, action: Action,
                              secondary: Bool = false, activate: @escaping () -> Void) -> some View {
        let pending = inFlight?.action == action
        return Button(action: activate) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .fixedSize(horizontal: false, vertical: true)
                    if pending {
                        Text(action == .stop ? "Stopping…" : "Submitting…")
                            .font(WolfpackType.font(12, relativeTo: .footnote))
                            .foregroundStyle(palette.quiet)
                            .accessibilityHidden(true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Group {
                    if pending {
                        ProgressView().controlSize(.small).tint(palette.accent)
                    } else {
                        Image(systemName: symbol).foregroundStyle(palette.accent)
                    }
                }
                .accessibilityHidden(true)
            }
        }
        .buttonStyle(ChatCardActionStyle(palette: palette, pending: pending))
        .font(WolfpackType.font(14, relativeTo: .body, weight: secondary ? .regular : .semibold))
        .foregroundStyle(secondary ? palette.quiet : palette.ink)
        .accessibilityValue(pending ? (action == .stop ? "Stopping" : "Submitting") : "")
        .disabled(inFlight != nil)
    }

    private func detail(_ text: String) -> some View {
        Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
             ?? AttributedString(text))
            .foregroundStyle(palette.quiet)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func send(_ text: String, title: String, action: Action) {
        let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard submit != nil, !answer.isEmpty, answer.utf16.count <= 2000 else { return }
        perform(.init(action: action, title: title, answer: answer))
    }

    private func perform(_ request: Request) {
        guard inFlight == nil, resolution == nil else { return }
        inFlight = request
        failure = nil
        editing = false
        Task {
            defer { inFlight = nil }
            do {
                if let answer = request.answer, let submit {
                    // The updated question's receipt, not a local success flag, renders the answer.
                    try await submit(question, answer)
                } else if request.action == .stop, let stop {
                    try await stop(question)
                    stopped = true
                }
            } catch {
                failure = (request, error.localizedDescription)
            }
        }
    }
}

extension View {
    func chatCardSurface(_ palette: WolfpackPalette, maxWidth: CGFloat = .infinity) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14)
        return padding(13)
            .frame(maxWidth: maxWidth, alignment: .leading)
            .background(palette.surface, in: shape)
            .overlay { shape.strokeBorder(palette.line).allowsHitTesting(false) }
    }
}

struct ChatCardActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let palette: WolfpackPalette
    let pending: Bool

    func makeBody(configuration: Configuration) -> some View {
        let highlighted = pending || configuration.isPressed
        return configuration.label
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(highlighted ? palette.hover : palette.canvas, in: RoundedRectangle(cornerRadius: 9))
            .overlay {
                RoundedRectangle(cornerRadius: 9).strokeBorder(highlighted ? palette.accent : palette.line)
                    .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            .opacity(isEnabled || pending ? 1 : 0.65)
    }
}

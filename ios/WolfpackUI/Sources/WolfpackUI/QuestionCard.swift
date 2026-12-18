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

    @State private var draft = ""
    @State private var showsDraft = false
    @State private var busy = false
    @State private var outcome: String?
    @State private var error: String?
    @FocusState private var editing: Bool

    var body: some View {
        let resolution = question.recordedAnswer == nil ? outcome : "Answer recorded"
        VStack(alignment: .leading, spacing: 10) {
            Label(resolution ?? "Needs your answer",
                  systemImage: resolution == nil ? "questionmark.bubble" : "checkmark.circle")
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
            Text(question.text)
                .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
            if let context = question.context, !context.isEmpty { detail(context) }
            if let answer = question.recordedAnswer { Text(answer).foregroundStyle(palette.quiet) }
            if submit != nil && resolution == nil {
                ForEach(Array(question.answers.enumerated()), id: \.offset) { index, answer in
                    Button { send(answer) } label: {
                        HStack(spacing: 8) {
                            Text(question.answerLabels[index]).frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "arrow.right").foregroundStyle(palette.accent)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .frame(minHeight: 44)
                        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                        .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(palette.line) }
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
                if question.answers.isEmpty && question.canStop && !question.packMessageBody {
                    Button("Continue where possible") {
                        send("Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.")
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .disabled(busy)
                }
                if showsDraft || question.packMessageBody {
                    HStack(alignment: .bottom, spacing: 8) {
                        TextField(question.packMessageBody ? "Message to the Pack" : "Your answer", text: $draft, axis: .vertical)
                            .lineLimit(1...4)
                            .padding(9)
                            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
                            .focused($editing)
                        Button(question.packMessageBody ? "Send to Pack" : "Send answer", systemImage: "arrow.up") { send(draft) }
                            .labelStyle(.iconOnly)
                            .frame(width: 44, height: 44)
                            .foregroundStyle(palette.accent)
                            .buttonStyle(.plain)
                            .disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.utf16.count > 2000)
                    }
                } else {
                    Button(question.answers.isEmpty ? "Reply with a detail" : "Write a different answer") {
                        showsDraft = true
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .disabled(busy)
                }
            }
            if let stop, question.canStop, resolution == nil {
                Button(question.packMessageBody ? "Cancel message" : "Stop assignment") {
                    resolve(as: "Assignment stopped") { try await stop(question) }
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .frame(minHeight: 44)
                .disabled(busy)
            }
            if question.answers != question.answerLabels, resolution == nil {
                DisclosureGroup("Decision details") {
                    ForEach(Array(question.answers.enumerated()), id: \.offset) { index, answer in
                        detail(question.answerLabels[index] + ": " + answer)
                    }
                }
            }
            if busy { detail("Saving…") }
            if resolution == nil, let error { detail(error) }
            if let nextStep = question.nextStep, !nextStep.isEmpty { detail(nextStep) }
        }
        .font(WolfpackType.font(14, relativeTo: .body))
        .padding(13)
        .frame(maxWidth: 560, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line) }
        .onChange(of: showsDraft) { _, shown in editing = shown }
    }

    private func detail(_ text: String) -> some View {
        Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
             ?? AttributedString(text))
            .foregroundStyle(palette.quiet)
    }

    private func send(_ text: String) {
        guard let submit else { return }
        let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty, answer.utf16.count <= 2000 else { return }
        resolve(as: "Answer sent") { try await submit(question, answer) }
    }

    private func resolve(as label: String, _ operation: @escaping () async throws -> Void) {
        guard !busy, outcome == nil else { return }
        busy = true
        editing = false
        error = nil
        Task {
            defer { busy = false }
            do {
                try await operation()
                outcome = label
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

import SwiftUI
import WolfpackKit

struct DesignDecisionCard: View {
    let decision: PackDesignDecision
    let palette: WolfpackPalette
    let read: ((PackDesignDecision.Variant) async throws -> Data)?
    let preview: (PackDesignDecision.Variant, Data) -> Void
    let submit: ((PackDesignDecision.Answer) async throws -> Void)?

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var selected: String?
    @State private var showsResponse = false
    @State private var draft = ""
    @State private var expanded = false
    @State private var sending = false
    @State private var saved: PackDesignDecision.Answer?
    @State private var error: String?

    private var state: PackDesignDecision.State {
        decision.state == .pending ? saved.map { .recorded($0) } ?? .pending : decision.state
    }

    private var customAnswer: PackDesignDecision.Answer? {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty || text.utf16.count > 4000 ? nil : .custom(text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Design review", systemImage: "photo.on.rectangle.angled")
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
            Text(decision.question)
                .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            if let reason = decision.reason, decision.recommended != nil {
                caption(reason)
            }

            if state == .pending || expanded { variants }
            switch state {
            case .pending:
                if submit != nil {
                    decisionControls
                } else {
                    caption("Waiting for a decision")
                }
            case .recorded(let answer):
                Label(receipt(answer), systemImage: "checkmark.circle")
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("design-decision-receipt")
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .textSelection(.enabled)
                showVariants
            case .closed:
                caption("Decision closed")
                showVariants
            }
        }
        .padding(12)
        .frame(maxWidth: 560, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
        .foregroundStyle(palette.ink)
        .sheet(isPresented: $showsResponse) {
            responseEditor
                .presentationBackground(palette.canvas)
                .interactiveDismissDisabled(sending)
        }
    }

    private var variants: some View {
        let columns = typeSize.isAccessibilitySize ? 1 : 2
        let rows = Array(stride(from: 0, to: decision.variants.count, by: columns))
        return Grid(alignment: .topLeading, horizontalSpacing: 8, verticalSpacing: 8) {
            ForEach(rows, id: \.self) { index in
                GridRow {
                    ForEach(decision.variants[index..<min(index + columns, decision.variants.count)]) {
                        variantTile($0)
                    }
                }
            }
        }
    }

    private func variantTile(_ variant: PackDesignDecision.Variant) -> some View {
        let picked = selected == variant.id && state == .pending
        return VStack(alignment: .leading, spacing: 0) {
            ChatPhotoTile(photo: variant.photo, palette: palette,
                          read: read.map { read in { try await read(variant) } },
                          previewHeight: 103, open: { preview(variant, $0) })
                .accessibilityIdentifier("design-variant-preview-" + variant.id)
            if submit != nil && state == .pending {
                Button {
                    selected = variant.id
                    error = nil
                } label: {
                    variantName(variant, picked: picked)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Choose \(variant.label), \(variant.title)")
                .accessibilityAddTraits(picked ? .isSelected : [])
                .accessibilityIdentifier("design-variant-select-" + variant.id)
                .disabled(sending)
            } else {
                variantName(variant, picked: false)
            }
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(picked ? palette.accent.opacity(0.13) : palette.canvas, in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12).strokeBorder(picked ? palette.accent : palette.line)
                .allowsHitTesting(false)
        }
    }

    private func variantName(_ variant: PackDesignDecision.Variant, picked: Bool) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text(variant.label)
                .foregroundStyle(palette.accent)
            VStack(alignment: .leading, spacing: 2) {
                Text(variant.title)
                    .fixedSize(horizontal: false, vertical: true)
                if decision.recommended == variant.id {
                    caption("Recommended")
                }
            }
            Spacer(minLength: 0)
            if submit != nil && state == .pending {
                Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(picked ? palette.accent : palette.quiet)
                    .accessibilityHidden(true)
            }
        }
        .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
        .padding(.horizontal, 4)
        .padding(.vertical, 7)
        .frame(minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var decisionControls: some View {
        let answer = selected.map(PackDesignDecision.Answer.variant)
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                showsResponse = true
                error = nil
            } label: {
                Text("Write a different response")
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.accent)
            .disabled(sending)
            if let error { caption(error) }
            Button { send(answer) } label: {
                Text(sending ? "Saving decision…" : "Submit decision")
                    .font(WolfpackType.font(14, relativeTo: .body, weight: .semibold))
                    .foregroundStyle(answer == nil || sending ? palette.quiet : palette.canvas)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(answer == nil || sending ? palette.canvas : palette.accent, in: RoundedRectangle(cornerRadius: 10))
            }
                .buttonStyle(.plain)
                .disabled(answer == nil || sending)
                .accessibilityIdentifier("submit-design-decision")
        }
    }

    private var responseEditor: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button("Close written response", systemImage: "xmark") {
                    showsResponse = false
                    error = nil
                }
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .foregroundStyle(palette.quiet)
                .disabled(sending)
                Text("Your response")
                    .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                Button { send(customAnswer) } label: {
                    Text(sending ? "Saving…" : "Submit")
                        .font(WolfpackType.font(14, relativeTo: .body, weight: .semibold))
                        .foregroundStyle(customAnswer == nil || sending ? palette.quiet : palette.accent)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .disabled(customAnswer == nil || sending || state != .pending || submit == nil)
                .accessibilityIdentifier("submit-design-response")
            }
            .buttonStyle(.plain)
            .padding(.leading, 6)
            .padding(.trailing, 16)
            .padding(.vertical, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    caption(decision.question)
                    TextField("Write your response", text: $draft, axis: .vertical)
                        .font(WolfpackType.font(16, relativeTo: .body))
                        .lineLimit(3...10)
                        .padding(12)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityIdentifier("design-custom-response")
                        .disabled(sending || state != .pending)
                    if let error { caption(error) }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(palette.ink)
    }

    private var showVariants: some View {
        Button {
            expanded.toggle()
        } label: {
            Label(expanded ? "Hide variants" : "View variants again", systemImage: expanded ? "chevron.up" : "photo.on.rectangle")
                .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    private func receipt(_ answer: PackDesignDecision.Answer) -> String {
        switch answer {
        case .variant(let id):
            decision.variants.first(where: { $0.id == id }).map { "Selected \($0.label) · \($0.title)" } ?? "Decision recorded"
        case .custom(let text): text
        }
    }

    private func caption(_ message: String) -> some View {
        Text(message)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    private func send(_ answer: PackDesignDecision.Answer?) {
        guard !sending, let submit, let answer else { return }
        sending = true
        error = nil
        Task {
            defer { sending = false }
            do {
                try await submit(answer)
                saved = answer
                showsResponse = false
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

extension PackDesignDecision.Variant {
    var photo: WolfpackChatAttachment {
        .init(id: id + "/" + version, name: "\(label) · \(title)", type: "image/png", size: nil, hash: version)
    }
}

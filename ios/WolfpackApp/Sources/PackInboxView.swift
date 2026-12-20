import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackInboxView: View {
    let items: [PackInbox.Item]
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let connected: Bool
    let canReview: Bool
    let open: (PackInbox.Item) -> Void
    let answer: (PackInbox.Item, PackOwnerQuestion.Inline.Choice) async throws -> Void
    let review: (PackInbox.Item, Bool) async throws -> Void

    private enum Page: String, CaseIterable {
        case inbox = "New"
        case reviewed = "Reviewed"
    }

    @State private var page: Page = .inbox
    @State private var working: Set<String> = []
    @State private var error: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let membersByID = Dictionary(members.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let groups = Dictionary(grouping: items, by: \.category)
        VStack(spacing: 0) {
            filter
            if !connected || error != nil {
                Text(error ?? "Reconnecting to this Pack…")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 16).padding(.bottom, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    if page == .inbox {
                        let decisions = groups[.decision] ?? []
                        let updates = groups[.update] ?? []
                        if decisions.isEmpty && updates.isEmpty {
                            empty("You’re caught up", detail: "New decisions and updates will appear here.")
                        }
                        if !decisions.isEmpty { section("Needs a decision", items: decisions, members: membersByID) }
                        if !updates.isEmpty { section("Agent updates", items: updates, members: membersByID) }
                    } else {
                        let reviewed = groups[.reviewed] ?? []
                        if reviewed.isEmpty { empty("Nothing reviewed yet", detail: "Updates you mark reviewed will stay here.") }
                        else { section("Reviewed updates", items: reviewed, members: membersByID) }
                    }
                }
                .padding(16)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .id(page)
        }
    }

    private var filter: some View {
        HStack(spacing: 4) {
            ForEach(Page.allCases, id: \.self) { tab in
                Button {
                    error = nil
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { page = tab }
                } label: {
                    Text(tab.rawValue)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(tab == page ? palette.ink : palette.quiet)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(tab == page ? palette.surface : .clear, in: RoundedRectangle(cornerRadius: 9))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("pack-inbox-filter-" + tab.rawValue.lowercased())
                .accessibilityAddTraits(tab == page ? .isSelected : [])
            }
        }
        .padding(4)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 13))
        .padding(.horizontal, 16)
        .padding(.top, 14)
    }

    private func section(_ title: String, items: [PackInbox.Item], members: [String: WolfpackMember]) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title)
                .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            LazyVStack(spacing: 0) {
                ForEach(items) { item in
                    if item.id != items.first?.id {
                        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 50)
                    }
                    row(item, member: members[item.member])
                }
            }
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
        }
    }

    private func row(_ item: PackInbox.Item, member: WolfpackMember?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 2) {
                if item.opensOnPhone {
                    Button { open(item) } label: { summary(item, member: member) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("pack-inbox-entry-" + item.id)
                        .accessibilityLabel(item.title)
                        .accessibilityValue(metadata(item, member: member))
                        .accessibilityHint("Opens this message in chat")
                } else {
                    summary(item, member: member)
                        .accessibilityElement(children: .combine)
                }
                if canReview && item.category != .decision {
                    reviewButton(item)
                }
            }
            if canReview, let question = item.inlineQuestion {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(question.choices.enumerated()), id: \.offset) { index, choice in
                        choiceButton(choice, index: index, item: item)
                    }
                    if working.contains(item.id) {
                        WolfpackLoadingLine("Sending answer", palette: palette)
                    }
                }
                .padding(.horizontal, 11)
                .padding(.bottom, 11)
            }
        }
    }

    private func choiceButton(_ choice: PackOwnerQuestion.Inline.Choice, index: Int, item: PackInbox.Item) -> some View {
        let busy = working.contains(item.id)
        return Button {
            guard connected, working.insert(item.id).inserted else { return }
            error = nil
            Task {
                defer { working.remove(item.id) }
                do { try await answer(item, choice) }
                catch { self.error = error.localizedDescription }
            }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(choice.label)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
                if choice.label != choice.answer {
                    Text(choice.answer)
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 9))
            .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(palette.line).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!connected || busy)
        .opacity(!connected || busy ? 0.6 : 1)
        .accessibilityLabel(choice.label)
        .accessibilityValue(choice.label == choice.answer ? "" : choice.answer)
        .accessibilityIdentifier("pack-inbox-choice-\(item.id)-\(index)")
    }

    private func summary(_ item: PackInbox.Item, member: WolfpackMember?) -> some View {
        HStack(alignment: .top, spacing: 10) {
            WolfpackFace(color: member?.color ?? "slate", glasses: member?.glasses ?? false)
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(metadata(item, member: member))
                    .font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                    .foregroundStyle(palette.quiet)
                Text(item.title)
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(3)
                if let detail = item.detail, !detail.isEmpty {
                    Text(detail)
                        .font(WolfpackType.font(13, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(2)
                }
                if !item.opensOnPhone {
                    Label("Review on your Mac", systemImage: "desktopcomputer")
                        .font(WolfpackType.font(12, relativeTo: .caption))
                        .foregroundStyle(palette.accent)
                }
            }
            Spacer(minLength: 4)
            if item.opensOnPhone && (item.category == .decision || !canReview) {
                Image(systemName: "arrow.up.right").font(.caption)
                    .foregroundStyle(palette.quiet).accessibilityHidden(true)
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func metadata(_ item: PackInbox.Item, member: WolfpackMember?) -> String {
        [member?.name, item.source.rawValue, item.date.formatted(date: .abbreviated, time: .omitted)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    private func reviewButton(_ item: PackInbox.Item) -> some View {
        let reviewed = item.category == .reviewed
        let title = reviewed ? "Move back to updates" : "Mark reviewed"
        return Button {
            guard connected, working.insert(item.id).inserted else { return }
            error = nil
            Task {
                defer { working.remove(item.id) }
                do { try await review(item, !reviewed) }
                catch { self.error = error.localizedDescription }
            }
        } label: {
            Group {
                if working.contains(item.id) {
                    WolfpackLoadingDots(palette: palette)
                } else {
                    Image(systemName: reviewed ? "arrow.uturn.backward" : "checkmark")
                        .font(.system(size: 15, weight: .semibold))
                }
            }
            .foregroundStyle(palette.accent)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!connected || working.contains(item.id))
        .accessibilityLabel(title)
        .accessibilityValue(item.title)
        .accessibilityIdentifier("pack-inbox-review-" + item.id)
        .padding(.trailing, 4)
    }

    private func empty(_ title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Text(detail).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
    }
}

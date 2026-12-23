import WolfpackKit
import SwiftUI

public struct GitHubActivityCard: Equatable, Sendable {
    public struct Row: Identifiable, Equatable, Sendable {
        public let id: String
        let url: URL?
        let feedback: URL?
        let label: String
        let state: String
        let detail: String
        let date: Date
        var itemID: String { url?.absoluteString ?? id }

        public init(id: String, url: String, label: String, state: String, detail: String, at: Double, feedback: String?) {
            self.id = id
            self.url = Self.githubURL(url)
            self.feedback = feedback.flatMap(Self.githubURL)
            self.label = label
            self.state = state
            self.detail = detail
            self.date = Date(timeIntervalSince1970: at / 1000)
        }

        private static func githubURL(_ value: String) -> URL? {
            guard value.range(of: #"^https://github\.com/[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}/(issues|pull)/[1-9][0-9]{0,8}(?:#(?:issuecomment-|discussion_r|pullrequestreview-)[1-9][0-9]*)?$"#, options: .regularExpression) != nil,
                  !value.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { return nil }
            return URL(string: value)
        }
    }

    let title: String
    let author: String
    let rows: [Row]
    let history: [Row]
    let fallback: String

    public init(title: String, author: String, rows: [Row], history: [Row], fallback: String) {
        self.title = title
        self.author = author
        self.rows = rows
        self.history = history
        self.fallback = fallback
    }
}

struct GitHubActivityView: View {
    let entryID: String
    let card: GitHubActivityCard
    let palette: WolfpackPalette
    let showChanges: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Label(card.title, systemImage: "pawprint.fill")
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 6)

            if card.rows.isEmpty {
                Text(card.fallback)
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
            }
            ForEach(card.rows.prefix(4), id: \.itemID) { row in
                GitHubActivityRow(row: row, palette: palette)
                    .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
            }
            if !card.history.isEmpty {
                Button(action: showChanges) {
                    HStack(spacing: 6) {
                        Text("View changes")
                        if card.rows.count > 4 {
                            Text("· \(card.rows.count) items").foregroundStyle(palette.quiet)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "arrow.up.right").accessibilityHidden(true)
                    }
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(card.title)
                .accessibilityIdentifier("github-activity-changes-" + entryID)
                .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, card.history.isEmpty ? 8 : 0)
        .frame(maxWidth: 430, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct GitHubActivityHistory: View {
    let card: GitHubActivityCard
    let palette: WolfpackPalette

    var body: some View {
        let currentIDs = Set(card.rows.map(\.id))
        let earlier = card.history.reversed().filter { !currentIDs.contains($0.id) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(card.author)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(.top, 4)
                heading("Current")
                ForEach(card.rows, id: \.itemID) { row in
                    GitHubActivityRow(row: row, palette: palette, showsDetail: true)
                    divider
                }
                if !earlier.isEmpty {
                    heading("History")
                    ForEach(earlier) { row in
                        GitHubActivityRow(row: row, palette: palette, showsDetail: true)
                        divider
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 18)
        }
        .accessibilityIdentifier("github-activity-history")
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(15, relativeTo: .subheadline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 16)
            .padding(.bottom, 5)
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).accessibilityHidden(true)
    }
}

private struct GitHubActivityRow: View {
    let row: GitHubActivityCard.Row
    let palette: WolfpackPalette
    var showsDetail = false

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                : AnyLayout(HStackLayout(spacing: 9))
            layout {
                if let url = row.url {
                    Link(destination: url) {
                        Text(row.label)
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(palette.accent)
                } else {
                    Text(row.label)
                }
                if !row.state.isEmpty {
                    Label(row.state, systemImage: statusIcon)
                        .labelStyle(.titleAndIcon)
                        .foregroundStyle(palette.ink)
                        .contentTransition(.opacity)
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: row.state)
                }
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Text(WolfpackDate.label(row.date, showsDetail ? .timestamp : .message))
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .monospacedDigit()
            }
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .frame(minHeight: 44)
            if showsDetail && !row.detail.isEmpty {
                Text(row.detail)
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if showsDetail, let link = row.feedback {
                Link("View feedback", destination: link)
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
            }
        }
        .padding(.bottom, showsDetail ? 8 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var statusIcon: String {
        switch row.state {
        case "Closed", "Merged": "pawprint.fill"
        case "Running": "circle.dotted"
        default: "circle"
        }
    }
}

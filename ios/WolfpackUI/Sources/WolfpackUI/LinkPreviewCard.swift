import SwiftUI
import WolfpackKit

private struct LinkPreviewLoader: EnvironmentKey {
    static let defaultValue: (@MainActor @Sendable (String) async -> WolfpackLinkPreview?)? = nil
}

public extension EnvironmentValues {
    /// Asks the server for a page's title. Used only for links the signed-in person typed or sent.
    var loadLinkPreview: (@MainActor @Sendable (String) async -> WolfpackLinkPreview?)? {
        get { self[LinkPreviewLoader.self] }
        set { self[LinkPreviewLoader.self] = newValue }
    }
}

struct LinkPreviewCard: View {
    let text: String
    let palette: WolfpackPalette
    @Environment(\.loadLinkPreview) private var load
    @Environment(\.openURL) private var openURL
    @State private var preview: WolfpackLinkPreview?
    @MainActor private static var seen: [String: WolfpackLinkPreview] = [:]

    /// The first web link, without the punctuation that ends a sentence.
    static func firstLink(_ text: String) -> URL? {
        guard let range = text.range(of: #"https://[^\s<>"'`]+"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        var link = String(text[range])
        while let last = link.last, ".,;:!?])}*_".contains(last) { link.removeLast() }
        return URL(string: link)
    }

    var body: some View {
        let link = Self.firstLink(text)
        // A container, because a task on an empty group never starts.
        VStack(spacing: 0) {
            if let link, let preview {
                Button { openURL(link) } label: { card(preview) }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the link")
            }
        }
        .task(id: link) {
            preview = link.flatMap { Self.seen[$0.absoluteString] }
            guard let link, preview == nil, let load else { return }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let loaded = await load(link.absoluteString), !Task.isCancelled else { return }
            Self.seen[link.absoluteString] = loaded
            preview = loaded
        }
    }

    private func card(_ preview: WolfpackLinkPreview) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(preview.title).fontWeight(.semibold).foregroundStyle(palette.ink).lineLimit(2)
            if let description = preview.description {
                Text(description).foregroundStyle(palette.quiet).lineLimit(2)
            }
            Label(preview.site, systemImage: "globe")
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
        }
        .font(WolfpackType.font(13, relativeTo: .subheadline))
        .multilineTextAlignment(.leading)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(palette.line) }
        .accessibilityElement(children: .combine)
    }
}

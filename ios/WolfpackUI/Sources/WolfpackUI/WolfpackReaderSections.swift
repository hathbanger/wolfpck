import SwiftUI
import WolfpackKit

public struct WolfpackReaderSections<Content: View>: View {
    public enum Kind: String {
        case reply, document
    }

    private let document: [LibraryMarkdown.Block]
    private let kind: Kind
    private let palette: WolfpackPalette
    private let content: (ScrollViewProxy) -> Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding private var isPresented: Bool

    public init(blocks: [LibraryMarkdown.Block], kind: Kind, palette: WolfpackPalette, isPresented: Binding<Bool>,
                @ViewBuilder content: @escaping (ScrollViewProxy) -> Content) {
        self.document = blocks
        self.kind = kind
        self.palette = palette
        self._isPresented = isPresented
        self.content = content
    }

    private struct Heading: Identifiable {
        let id: String
        let destination: String
        let title: String
        let level: Int
        let preview: String?
    }

    private var sections: [Heading] {
        document.indices.compactMap { index in
            let block = document[index]
            guard case .heading(let level, let anchor) = block.style else { return nil }
            let title = String(block.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return nil }
            let next = index + 1
            let preview: String?
            if document.indices.contains(next), case .paragraph = document[next].style {
                preview = String(document[next].text.characters.prefix(160))
            } else {
                preview = nil
            }
            return Heading(id: anchor, destination: block.readerID, title: title, level: level, preview: preview)
        }
    }

    public var body: some View {
        let sections = sections
        let showingOutline = isPresented && sections.count > 1
        ScrollViewReader { reader in
            VStack(spacing: 0) {
                if sections.count > 1 { sectionsBar }
                content(reader)
                    .accessibilityHidden(showingOutline)
                    .allowsHitTesting(!showingOutline)
                    .overlay {
                        if showingOutline {
                            sectionList(sections) { section in
                                isPresented = false
                                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
                                    reader.scrollTo(section.destination, anchor: .top)
                                }
                            }
                        }
                    }
            }
        }
    }

    private var sectionsBar: some View {
        Button {
            isPresented.toggle()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: isPresented ? "chevron.left" : "list.bullet.indent")
                    .accessibilityHidden(true)
                Text(isPresented ? "Back to " + kind.rawValue : "Sections")
                Spacer(minLength: 0)
                if !isPresented {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .accessibilityHidden(true)
                }
            }
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .frame(minHeight: 44)
            .padding(.horizontal, 18)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
        .background(palette.canvas)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
        .accessibilityLabel(isPresented ? "Back to " + kind.rawValue + " from sections" : kind.rawValue.capitalized + " sections")
    }

    private func sectionList(_ sections: [Heading], select: @escaping (Heading) -> Void) -> some View {
        let topLevel = sections.map(\.level).min() ?? 1
        let titleCounts = Dictionary(grouping: sections, by: \.title).mapValues(\.count)
        return ScrollView {
            VStack(spacing: 0) {
                ForEach(sections) { section in
                    Button { select(section) } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(section.title)
                                    .font(WolfpackType.font(16, relativeTo: .body, weight: section.level == topLevel ? .semibold : .regular))
                                if titleCounts[section.title, default: 0] > 1, let preview = section.preview {
                                    Text(preview)
                                        .font(WolfpackType.font(12, relativeTo: .caption))
                                        .foregroundStyle(palette.quiet)
                                        .lineLimit(1)
                                }
                            }
                            .multilineTextAlignment(.leading)
                            Spacer(minLength: 4)
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(palette.quiet)
                                .accessibilityHidden(true)
                        }
                        .padding(.vertical, 8)
                        .padding(.leading, CGFloat(min(section.level - topLevel, 3)) * 12)
                        .frame(minHeight: 48)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(kind.rawValue + "-section-" + section.id)
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(palette.line).frame(height: 1).allowsHitTesting(false)
                    }
                }
            }
            .frame(maxWidth: 680)
            .padding(.horizontal, 18)
            .frame(maxWidth: .infinity)
        }
        .accessibilityLabel("Sections in this " + kind.rawValue)
        .background(palette.canvas)
    }
}

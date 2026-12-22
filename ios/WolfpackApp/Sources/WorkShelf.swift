import SwiftUI
import WolfpackUI

/// A short next-card peek makes the horizontal axis visible without a row of controls.
struct WorkShelf<Row, ID: Hashable, Card: View>: View {
    let title: String
    let rows: [Row]
    let id: KeyPath<Row, ID>
    let palette: WolfpackPalette
    @ViewBuilder let card: (Row, Bool) -> Card
    @State private var selection: ID?

    var body: some View {
        let current = rows.firstIndex { $0[keyPath: id] == selection } ?? 0
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                if rows.count > 1 {
                    Text("\(current + 1) / \(rows.count)").monospacedDigit()
                        .font(.caption).foregroundStyle(palette.quiet)
                        .accessibilityLabel("Card \(current + 1) of \(rows.count)")
                }
            }
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(rows, id: id) { row in
                        card(row, row[keyPath: id] == (selection ?? rows.first?[keyPath: id]))
                            .padding(14)
                            .containerRelativeFrame(.horizontal) { width, _ in
                                rows.count > 1 ? max(1, width - 32) : width
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
                    }
                }
                .scrollTargetLayout()
                .padding(.trailing, rows.count > 1 ? 32 : 0)
            }
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $selection, anchor: .leading)
            .accessibilityIdentifier("work-shelf-" + title)
        }
    }
}

import SwiftUI

/// Keep the picker as close to the center as the edge controls allow.
/// Give names that need to wrap the whole second row.
struct CompactChatHeaderLayout: Layout {
    var forceStacked: Bool
    private static let gap: CGFloat = 4

    struct Rows {
        let leading: CGRect
        let picker: CGRect
        let trailing: CGRect

        var height: CGFloat { max(leading.maxY, max(picker.maxY, trailing.maxY)) }
    }

    private static func inlineWidth(leading: CGSize, picker: CGSize, trailing: CGSize) -> CGFloat {
        leading.width + picker.width + trailing.width + 2 * gap
    }

    func usesTwoRows(width: CGFloat, leading: CGSize, picker: CGSize, trailing: CGSize) -> Bool {
        forceStacked || Self.inlineWidth(leading: leading, picker: picker, trailing: trailing) > width
    }

    static func rows(width: CGFloat, leading: CGSize, picker: CGSize, trailing: CGSize, stacked: Bool) -> Rows {
        let sidesHeight = max(leading.height, trailing.height)
        let firstRowHeight = stacked ? sidesHeight : max(sidesHeight, picker.height)
        let centered = (width - picker.width) / 2
        let firstAvailableX = leading.width + gap
        let lastAvailableX = width - trailing.width - gap - picker.width
        let pickerX = stacked ? centered : min(max(centered, firstAvailableX), lastAvailableX)
        return Rows(
            leading: CGRect(x: 0, y: (firstRowHeight - leading.height) / 2,
                            width: leading.width, height: leading.height),
            picker: CGRect(x: pickerX,
                           y: stacked ? firstRowHeight + gap : (firstRowHeight - picker.height) / 2,
                           width: picker.width, height: picker.height),
            trailing: CGRect(x: width - trailing.width, y: (firstRowHeight - trailing.height) / 2,
                             width: trailing.width, height: trailing.height)
        )
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let (width, rows) = arrange(proposedWidth: proposal.width, subviews: subviews)
        return CGSize(width: width, height: rows.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (_, rows) = arrange(proposedWidth: bounds.width, subviews: subviews)
        for (subview, frame) in zip(subviews, [rows.leading, rows.picker, rows.trailing]) {
            subview.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                          anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }

    private func arrange(proposedWidth: CGFloat?, subviews: Subviews) -> (CGFloat, Rows) {
        let leading = subviews[0].sizeThatFits(.unspecified)
        let idealPicker = subviews[1].sizeThatFits(.unspecified)
        let trailing = subviews[2].sizeThatFits(.unspecified)
        let available = (proposedWidth?.isFinite == true ? proposedWidth : nil)
            ?? Self.inlineWidth(leading: leading, picker: idealPicker, trailing: trailing)
        let width = max(available, leading.width + Self.gap + trailing.width)
        let stacked = usesTwoRows(width: width, leading: leading, picker: idealPicker, trailing: trailing)
        let picker = stacked ? subviews[1].sizeThatFits(ProposedViewSize(width: width, height: nil)) : idealPicker
        return (width, Self.rows(width: width, leading: leading, picker: picker, trailing: trailing, stacked: stacked))
    }
}

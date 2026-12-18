import SwiftUI

struct ChatUnreadBadge: View {
    let count: Int
    let palette: WolfpackPalette

    var body: some View {
        if count > 0 {
            Text(count > 99 ? "99+" : String(count))
                .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold).monospacedDigit())
                .foregroundStyle(palette.accent)
                .padding(.horizontal, 6)
                .frame(minWidth: 22, minHeight: 22)
                .background(palette.accent.opacity(0.13), in: Capsule())
                .accessibilityHidden(true)
        }
    }

    static func label(_ count: Int) -> String {
        count > 0 ? "\(count) unread" : ""
    }
}

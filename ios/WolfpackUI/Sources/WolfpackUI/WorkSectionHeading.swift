import SwiftUI

public struct WorkSectionHeading: View {
    private let title: String
    private let systemImage: String
    private let palette: WolfpackPalette
    @ScaledMetric(relativeTo: .headline) private var iconWidth: CGFloat = 22

    public init(_ title: String, systemImage: String, palette: WolfpackPalette) {
        self.title = title
        self.systemImage = systemImage
        self.palette = palette
    }

    public var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(palette.accent)
                .frame(width: iconWidth)
                .accessibilityHidden(true)
            Text(title)
                .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                .foregroundStyle(palette.ink)
                .multilineTextAlignment(.leading)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

import SwiftUI

public struct WolfpackBrandMark: View {
    private let color: Color

    public init(color: Color) { self.color = color }

    public var body: some View {
        Image("WarlordMark", bundle: .module)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .foregroundStyle(color)
            .accessibilityHidden(true)
    }
}

public struct WolfpackWelcomeMark: View {
    private let palette: WolfpackPalette

    public init(palette: WolfpackPalette) { self.palette = palette }

    public var body: some View {
        VStack(spacing: 12) {
            WolfpackBrandMark(color: palette.ink)
                .frame(width: 62, height: 62)
                .frame(width: 92, height: 92)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 28))
                .overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(palette.line) }
                .accessibilityHidden(true)
            Text("Wolfpack")
                .font(WolfpackType.font(39, relativeTo: .largeTitle, weight: .semibold))
                .tracking(-1.5)
                .foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
        }
        .multilineTextAlignment(.center)
    }
}

public struct WolfpackWelcomeBackground: View {
    private let palette: WolfpackPalette

    public init(palette: WolfpackPalette) { self.palette = palette }

    public var body: some View {
        RadialGradient(colors: [palette.accent.opacity(palette.dark ? 0.15 : 0.09), .clear],
                       center: .top, startRadius: 20, endRadius: 380)
            .background(palette.canvas)
            .accessibilityHidden(true)
    }
}

import SwiftUI
import WolfpackUI

/// The resting frame uses the same sized asset and canvas as UILaunchScreen.
struct WolfpackLaunchScreen: View {
    let status: String?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var revealed = false

    var body: some View {
        GeometryReader { geometry in
            let size: CGFloat = 192
            let palette = WolfpackPalette.resolve("system", scheme: scheme)
            ZStack {
                Color("LaunchCanvas")
                ZStack {
                    RadialGradient(colors: [palette.accent.opacity(scheme == .dark ? 0.22 : 0.13), .clear],
                                   center: UnitPoint(x: 0.52, y: 0.46), startRadius: 3,
                                   endRadius: geometry.size.width * 0.83)
                    LaunchContours()
                        .foregroundStyle(palette.accent.opacity(scheme == .dark ? 0.22 : 0.17))
                }
                .opacity(revealed ? 1 : 0)
                .accessibilityHidden(true)
                WolfpackLaunchEmblem(size: size)
                VStack(spacing: 7) {
                    Text("Wolfpack")
                        .font(WolfpackType.font(38, relativeTo: .largeTitle, weight: .semibold))
                        .tracking(-1.6)
                        .accessibilityAddTraits(.isHeader)
                    if let status {
                        Text(status)
                            .font(WolfpackType.font(15, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                    }
                }
                .foregroundStyle(palette.ink)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 20)
                .padding(.top, geometry.size.height / 2 + size / 2 + 14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .opacity(revealed ? 1 : 0)
            }
        }
        .ignoresSafeArea()
        .task(id: scene) {
            guard scene == .active, !revealed else { return }
            let animate = !reduceMotion && !ProcessInfo.processInfo.isLowPowerModeEnabled
            withAnimation(animate ? .easeOut(duration: 0.55) : nil) { revealed = true }
        }
    }
}

struct WolfpackLaunchEmblem: View {
    let size: CGFloat
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var swept = false

    private var crest: some View {
        Image("LaunchMark").resizable().scaledToFit()
    }

    var body: some View {
        crest
            .overlay {
                if scene == .active && !reduceMotion && !ProcessInfo.processInfo.isLowPowerModeEnabled {
                    LinearGradient(colors: [.clear, .white.opacity(0.54), .clear],
                                   startPoint: .leading, endPoint: .trailing)
                        .frame(width: size * 0.34, height: size * 1.6)
                        .rotationEffect(.degrees(19))
                        .offset(x: (swept ? 1 : -1) * size)
                        .frame(width: size, height: size)
                        .mask(crest)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
            .task(id: scene) {
                guard scene == .active, !swept, !reduceMotion,
                      !ProcessInfo.processInfo.isLowPowerModeEnabled else { return }
                withAnimation(.easeInOut(duration: 1.10)) { swept = true }
            }
    }
}

/// A still field of elevation lines. Only the opacity of the field animates.
private struct LaunchContours: View {
    var body: some View {
        Canvas { context, size in
            let middle = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
            let unit = min(size.width, size.height) / 400
            for level in 0..<18 {
                let radius = (138 + CGFloat(level) * 13) * unit
                var contour = Path()
                for step in 0...128 {
                    let angle = CGFloat(step) * .pi / 64
                    let relief = 1 + 0.12 * sin(3 * angle + radius * 0.002)
                        + 0.07 * cos(5 * angle - radius * 0.004)
                    let x = cos(angle) * radius * relief
                    let y = sin(angle) * radius * relief * 0.76
                    let point = CGPoint(x: middle.x + x + y * 0.34, y: middle.y + y - x * 0.22)
                    if step == 0 { contour.move(to: point) } else { contour.addLine(to: point) }
                }
                contour.closeSubpath()
                context.stroke(contour, with: .foreground, lineWidth: level.isMultiple(of: 5) ? 0.9 : 0.5)
            }
        }
        .mask(LinearGradient(stops: [
            .init(color: .clear, location: 0.05), .init(color: .white, location: 0.32),
            .init(color: .white.opacity(0.65), location: 0.55), .init(color: .clear, location: 0.83)
        ], startPoint: .topLeading, endPoint: .bottomTrailing))
    }
}

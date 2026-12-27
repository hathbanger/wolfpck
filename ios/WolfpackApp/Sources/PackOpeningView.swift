import SwiftUI
import WolfpackUI

struct PackOpeningView: View {
    let name: String
    let palette: WolfpackPalette
    var detail = "Loading Pack data…"
    let error: String?
    let retry: () -> Void
    let close: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 16) {
            ZStack {
                Circle().fill(palette.surface).padding(14)
                Circle().strokeBorder(palette.line, lineWidth: 1)
                if error == nil {
                    TimelineView(.animation(paused: reduceMotion)) { tick in
                        let phase = tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.5)
                        Circle().trim(from: 0, to: 0.24)
                            .stroke(palette.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .rotationEffect(.degrees(reduceMotion ? -90 : phase * 240))
                    }
                }
                WolfpackBrandMark(color: palette.ink)
                    .frame(width: 58, height: 58)
            }
            .frame(width: 112, height: 112)
            .accessibilityHidden(true)
            Text(error == nil ? "Opening \(name)" : "Couldn’t open \(name)")
                .font(WolfpackType.font(27, relativeTo: .title, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Text(error ?? detail)
                .font(WolfpackType.font(15, relativeTo: .body))
                .foregroundStyle(palette.quiet)
            if error != nil {
                Button("Try again", action: retry)
                    .buttonStyle(.borderedProminent)
            }
            Button(error == nil ? "Cancel" : "Back", action: close)
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .padding(8)
                .frame(minHeight: 44)
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .background(palette.canvas.ignoresSafeArea())
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
    }
}

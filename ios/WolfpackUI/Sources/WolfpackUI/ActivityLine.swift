import SwiftUI

struct ActivityLine: View {
    let progress: WolfpackProgress
    let palette: WolfpackPalette

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var index = 0

    var body: some View {
        let working = progress.status == .working
        let phrases = DesktopAppearance.workingPhrases
        let phrase = progress.detail ?? (working ? phrases[index] : progress.status.label)
        HStack(spacing: 7) {
            indicator(working: working)
                .accessibilityHidden(true)
            Text(phrase)
                .lineLimit(1)
                .truncationMode(.tail)
                .contentTransition(.opacity)
            if working, let started = progress.startedAt {
                Text(started, style: .timer)
                    .monospacedDigit()
            }
        }
        .font(progress.status == .queued
            ? WolfpackType.font(12, relativeTo: .caption)
            : WolfpackType.font(14, relativeTo: .subheadline))
        .foregroundStyle(palette.quiet)
        .frame(minHeight: progress.status == .queued ? 20 : 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(progress.detail ?? progress.status.label)
        .task(id: scenePhase == .active && working && progress.detail == nil) {
            guard scenePhase == .active, working, progress.detail == nil else { return }
            index = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(4500)) } catch { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                    index = (index + 1) % phrases.count
                }
            }
        }
    }

    @ViewBuilder
    private func indicator(working: Bool) -> some View {
        if working {
            WolfpackLoadingDots(palette: palette)
        } else {
            Circle()
                .fill(palette.quiet)
                .frame(width: 6, height: 6)
        }
    }
}

public struct WolfpackLoadingDots: View {
    let palette: WolfpackPalette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    public init(palette: WolfpackPalette) { self.palette = palette }

    public var body: some View {
        Group {
            if scenePhase == .active && !reduceMotion {
                dots(active: nil)
                    .phaseAnimator([-1, 0, 1, 2]) { _, active in
                        dots(active: active)
                    } animation: { _ in .easeInOut(duration: 0.24) }
            } else {
                dots(active: nil)
            }
        }
        .accessibilityHidden(true)
    }

    private func dots(active: Int?) -> some View {
        HStack(spacing: 3) {
            ForEach(0..<3) { index in
                Circle()
                    .fill(RadialGradient(colors: [.white.opacity(0.65), palette.accent],
                                         center: .topLeading, startRadius: 0, endRadius: 4))
                    .frame(width: 5, height: 5)
                    .shadow(color: palette.accent.opacity(0.28), radius: 1, y: 1)
                    .scaleEffect(active == index ? 1.24 : 1)
                    .opacity(active == index || reduceMotion ? 1 : 0.55)
                    .offset(y: active == index ? -3 : 0)
            }
        }
        .frame(height: 8)
    }
}

public struct WolfpackLoadingLine: View {
    let title: String
    let palette: WolfpackPalette

    public init(_ title: String, palette: WolfpackPalette) {
        self.title = title
        self.palette = palette
    }

    public var body: some View {
        HStack(spacing: 8) {
            WolfpackLoadingDots(palette: palette)
            Text(title)
        }
        .font(WolfpackType.font(14, relativeTo: .subheadline))
        .foregroundStyle(palette.quiet)
        .accessibilityElement(children: .combine)
    }
}

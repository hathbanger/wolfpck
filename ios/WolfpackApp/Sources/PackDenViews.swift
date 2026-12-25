import SwiftUI
import WolfpackKit
import WolfpackUI

/// Each Pack's skyline stays the same between visits, so it becomes recognizable.
private struct RidgeShape: Shape {
    let seed: String

    func path(in rect: CGRect) -> Path {
        var state = seed.unicodeScalars.reduce(UInt64(14_695_981_039_346_656_037)) { ($0 ^ UInt64($1.value)) &* 1_099_511_628_211 }
        let steps = 6
        let points = (0...steps).map { index -> CGPoint in
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            let lift = CGFloat((state >> 33) % 100) / 100
            return CGPoint(x: rect.minX + rect.width * CGFloat(index) / CGFloat(steps), y: rect.minY + lift * 11)
        }
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: points[0])
        for (left, right) in zip(points, points.dropFirst()) {
            let middle = (left.x + right.x) / 2
            path.addCurve(to: right, control1: CGPoint(x: middle, y: left.y), control2: CGPoint(x: middle, y: right.y))
        }
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

private extension PackDen {
    /// A Pack without a color still needs a sky its ridge can stand against.
    func sky(_ palette: WolfpackPalette) -> Color {
        let color = project.colorTheme ?? "neutral"
        return color == "neutral" ? palette.ink.opacity(0.09) : palette.packAvatar(color)
    }
}

/// How high a wolf stands is its state: up when asking or working, only ears and eyes when resting.
struct PackRidge: View {
    let den: PackDen
    let wolves: [PackDen.Wolf]
    let palette: WolfpackPalette
    let faceSize: CGFloat
    let moving: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static func height(_ face: CGFloat) -> CGFloat { face * 1.7 }

    private func top(_ state: PackDen.WolfState) -> CGFloat {
        switch state {
        case .asking: faceSize * 0.24
        case .working: faceSize * 0.32
        case .queued, .unknown: faceSize * 0.52
        case .resting: faceSize * 0.72
        }
    }

    var body: some View {
        ZStack(alignment: .top) {
            HStack(spacing: 0) {
                ForEach(wolves) { wolf in
                    face(wolf)
                        .offset(y: top(wolf.state))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                }
            }
            RidgeShape(seed: den.id)
                .fill(palette.surface)
                .padding(.top, faceSize * 1.2)
        }
        .frame(height: Self.height(faceSize))
        .frame(maxWidth: .infinity)
        .clipped()
        .animation(reduceMotion ? nil : .spring(duration: 0.5), value: wolves.map(\.state))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func face(_ wolf: PackDen.Wolf) -> some View {
        let portrait = WolfpackFace(color: wolf.contact.color ?? "coral", glasses: wolf.contact.glasses ?? false)
            .frame(width: faceSize, height: faceSize)
            .opacity(wolf.state == .resting ? 0.55 : 1)
            .overlay(alignment: .topTrailing) {
                if wolf.state == .asking {
                    Image(systemName: "questionmark")
                        .font(.system(size: faceSize * 0.24, weight: .bold))
                        .foregroundStyle(palette.canvas)
                        .frame(width: faceSize * 0.42, height: faceSize * 0.42)
                        .background(palette.packAccent(den.project.colorTheme), in: Circle())
                        .offset(x: faceSize * 0.14, y: -faceSize * 0.1)
                }
            }
        if wolf.state == .working && moving && !reduceMotion {
            portrait.phaseAnimator([false, true]) { view, raised in
                view.offset(y: raised ? -3 : 2)
            } animation: { _ in .easeInOut(duration: 1.1) }
        } else {
            portrait
        }
    }
}

/// A Pack with something going on: who is up, and the few lines worth reading.
struct PackDenCard<Options: View>: View {
    let den: PackDen
    let palette: WolfpackPalette
    let iconURL: URL?
    let moving: Bool
    let unread: (String) -> Int
    let openingPhase: (ChatOpeningRow) -> ChatOpeningPhase?
    let openPack: () -> Void
    let openWolf: (PackDen.Wolf) -> Void
    let openLine: (PackDen.Line) -> Void
    let showAll: () -> Void
    @ViewBuilder let options: Options

    private var shown: [PackDen.Wolf] { Array(den.wolves.prefix(den.wolves.count > 5 ? 4 : 5)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Button(action: openPack) {
                    HStack(spacing: 10) {
                        PackHeaderIcon(url: iconURL, size: 22).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(den.project.name)
                                .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                                .accessibilityAddTraits(.isHeader)
                            Text(den.status)
                                .font(WolfpackType.font(13, relativeTo: .caption, weight: den.needs > 0 ? .semibold : .regular))
                                .foregroundStyle(den.needs > 0 ? palette.packAccent(den.project.colorTheme) : palette.quiet)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the Pack page")
                .accessibilityIdentifier("mobile-pack-card-" + den.id)
                options
            }
            .padding(.leading, 16)
            .padding(.trailing, 6)
            .padding(.top, 8)
            if !shown.isEmpty { pack }
            VStack(spacing: 0) {
                ForEach(den.lines) { line in
                    Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 16).accessibilityHidden(true)
                    lineRow(line)
                }
            }
            .background(palette.surface)
        }
        .background(den.sky(palette))
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private var pack: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                PackRidge(den: den, wolves: shown, palette: palette, faceSize: 50, moving: moving)
                    .frame(maxWidth: .infinity)
            }
            HStack(alignment: .top, spacing: 0) {
                ForEach(shown) { wolf in
                    Text(wolf.contact.name)
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: wolf.state == .resting ? .regular : .semibold))
                        .foregroundStyle(wolf.state == .resting ? palette.quiet : palette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .overlay(alignment: .topTrailing) {
                            if unread(wolf.contact.thread) > 0 {
                                Circle().fill(palette.accent).frame(width: 7, height: 7).offset(x: 9, y: 2)
                            }
                        }
                        .padding(.horizontal, 8)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.bottom, 12)
            .background(palette.surface)
            .accessibilityHidden(true)
        }
        .overlay {
            HStack(spacing: 0) {
                ForEach(shown) { wolf in
                    let row = ChatOpeningRow.wolf(den.id, wolf.id)
                    Button { openWolf(wolf) } label: {
                        Color.clear.contentShape(Rectangle())
                            .overlay { if openingPhase(row) == .loading { ProgressView().controlSize(.small) } }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(spoken(wolf))
                    .chatOpeningAccessibility(openingPhase(row), unread: unread(wolf.contact.thread))
                    .accessibilityIdentifier("pack-wolf-" + wolf.id)
                }
            }
        }
        .overlay(alignment: .topTrailing) {
            if den.wolves.count > shown.count {
                Button("+\(den.wolves.count - shown.count)", action: showAll)
                    .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
                    .foregroundStyle(palette.quiet)
                    .buttonStyle(.plain)
                    .frame(minWidth: 44, minHeight: 32)
                    .accessibilityLabel("All chats in \(den.project.name)")
            }
        }
    }

    private func spoken(_ wolf: PackDen.Wolf) -> String {
        let state: String? = switch wolf.state {
        case .asking: "needs you"
        case .working: "working"
        case .queued: "queued"
        case .resting: "resting"
        case .unknown: nil
        }
        return [wolf.contact.name, wolf.isAlpha ? "Alpha" : nil, state].compactMap { $0 }.joined(separator: ", ")
    }

    private func lineRow(_ line: PackDen.Line) -> some View {
        let phase = openingPhase(.packLine(den.id, line.id))
        let lead = switch line.kind {
        case .asks: line.agent + " asks"
        case .working: line.agent + " is working on"
        case .finished: line.agent + " finished"
        }
        return Button { openLine(line) } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(lead)
                            .foregroundStyle(line.kind == .asks ? palette.packAccent(den.project.colorTheme) : palette.quiet)
                        Spacer(minLength: 0)
                        if let date = line.date { Text(WolfpackDate.label(date, .compact)).foregroundStyle(palette.quiet) }
                    }
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    Text(line.title)
                        .font(WolfpackType.font(16, relativeTo: .body, weight: line.kind == .asks ? .semibold : .regular))
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ChatOpeningIndicator(phase: phase, palette: palette)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .chatOpeningAccessibility(phase)
        .accessibilityIdentifier("pack-line-" + line.id)
    }
}

/// A quiet Pack takes half the width; a tap opens its Pack page.
struct PackDenTile<Options: View>: View {
    let den: PackDen
    let palette: WolfpackPalette
    let iconURL: URL?
    let caption: String
    let unread: Int
    let phase: ChatOpeningPhase?
    let open: () -> Void
    @ViewBuilder let options: Options

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 0) {
                PackRidge(den: den, wolves: Array(den.wolves.prefix(3)), palette: palette, faceSize: 38, moving: false)
                    .padding(.top, 14)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(den.project.name)
                            .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                            .lineLimit(1)
                        if unread > 0 { Circle().fill(palette.accent).frame(width: 7, height: 7) }
                        Spacer(minLength: 0)
                        if phase == .loading || phase == .failed { ChatOpeningIndicator(phase: phase, palette: palette) }
                    }
                    Text(caption)
                        .font(WolfpackType.font(13, relativeTo: .caption))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(1)
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface)
            }
            .background(den.sky(palette))
            .clipShape(RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .chatOpeningAccessibility(nil, unread: unread)
        .accessibilityHint("Opens the Pack page")
        .accessibilityIdentifier("mobile-alpha-" + den.id)
        .overlay(alignment: .topLeading) {
            PackHeaderIcon(url: iconURL, size: 18).padding(12).allowsHitTesting(false).accessibilityHidden(true)
        }
        .overlay(alignment: .topTrailing) { options }
    }
}

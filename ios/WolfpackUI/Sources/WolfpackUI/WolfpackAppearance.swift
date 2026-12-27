import CoreText
import SwiftUI

public struct WolfpackPackColor: Identifiable, Sendable {
    public let id: String
    public let name: String
    let light: String
    let dark: String

    public static var options: [Self] { DesktopAppearance.packColors }
}

public struct WolfpackPalette: Sendable, Identifiable {
    public let id: String
    public let name: String
    public let dark: Bool
    let tokens: [UInt32]
    let ownerBubble: UInt32?

    public static var options: [Self] { DesktopAppearance.palettes }

    public static func resolve(_ id: String, scheme: ColorScheme) -> Self {
        let fallback = scheme == .dark ? "dark" : "light"
        let palette = id == "system" ? fallback : id
        return options.first { $0.id == palette } ?? options.first { $0.id == fallback }!
    }

    public var canvas: Color { Color(wolfpackRGB: tokens[0]) }
    var rail: Color { Color(wolfpackRGB: tokens[1]) }
    public var surface: Color { Color(wolfpackRGB: tokens[2]) }
    public var ink: Color { Color(wolfpackRGB: tokens[3]) }
    public var quiet: Color { Color(wolfpackRGB: tokens[4]) }
    public var line: Color { Color(wolfpackRGB: tokens[5]) }
    var bubble: Color { Color(wolfpackRGB: tokens[6]) }
    var hover: Color { Color(wolfpackRGB: tokens[7]) }
    public var accent: Color { Color(wolfpackRGB: tokens[8]) }

    private func packPalette(_ color: String?) -> Self? {
        guard let choice = WolfpackPackColor.options.first(where: { $0.id == color }),
              choice.id != "neutral" else { return nil }
        return Self.options.first { $0.id == (dark ? choice.dark : choice.light) }
    }

    public func packAvatar(_ color: String?) -> Color {
        packPalette(color)?.hover ?? surface
    }

    public func packAccent(_ color: String?) -> Color {
        packPalette(color)?.accent ?? accent
    }

    public var mine: Color {
        if let ownerBubble { return Color(wolfpackRGB: ownerBubble) }
        let channels = [16, 8, 0].map { shift in
            let bubble = Double((tokens[6] >> shift) & 255)
            let accent = Double((tokens[8] >> shift) & 255)
            return (bubble * 0.9 + accent * 0.1) / 255
        }
        return Color(.sRGB, red: channels[0], green: channels[1], blue: channels[2])
    }
}

extension Color {
    init(wolfpackRGB value: UInt32) {
        self.init(
            .sRGB,
            red: Double((value >> 16) & 255) / 255,
            green: Double((value >> 8) & 255) / 255,
            blue: Double(value & 255) / 255
        )
    }
}

@MainActor
public enum WolfpackType {
    static let registered: Bool = {
        guard let url = Bundle.module.url(forResource: "InstrumentSans", withExtension: "ttf") else { return false }
        return CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }()

    public static func font(_ size: CGFloat, relativeTo style: Font.TextStyle, weight: Font.Weight = .regular) -> Font {
        if registered {
            return Font.custom("InstrumentSans-Regular", size: size < 18 ? size + 1 : size, relativeTo: style).weight(weight)
        }
        return Font.system(style, weight: weight)
    }
}

public struct WolfpackFace: View {
    private let fill: Color
    private let eyes: Color
    private let glasses: Bool

    public init(color: String, glasses: Bool = false) {
        let paint = DesktopAppearance.wolfColors[color] ?? DesktopAppearance.wolfColors["coral"]!
        self.fill = Color(wolfpackRGB: paint[0])
        self.eyes = Color(wolfpackRGB: paint[2])
        self.glasses = glasses
    }

    public init(palette: WolfpackPalette) {
        self.fill = palette.ink
        self.eyes = palette.surface
        self.glasses = false
    }

    public var body: some View {
        Canvas { context, size in
            let scale = min(size.width, size.height) / 64
            let dx = (size.width - 64 * scale) / 2
            let dy = (size.height - 64 * scale) / 2
            func point(_ p: CGPoint) -> CGPoint {
                CGPoint(x: dx + p.x * scale, y: dy + p.y * scale)
            }
            func mirror(_ p: CGPoint) -> CGPoint {
                CGPoint(x: 64 - p.x, y: p.y)
            }
            let crown = DesktopAppearance.crown
            let side = DesktopAppearance.side
            var outline = Path()
            outline.move(to: point(crown))
            for (a, b, end) in side {
                outline.addCurve(to: point(end), control1: point(a), control2: point(b))
            }
            for index in side.indices.reversed() {
                let (a, b, _) = side[index]
                let start = index > 0 ? side[index - 1].2 : crown
                outline.addCurve(to: point(mirror(start)), control1: point(mirror(b)), control2: point(mirror(a)))
            }
            outline.closeSubpath()
            context.fill(outline, with: .color(fill))

            for direction in [-1.0, 1.0] {
                func eyePoint(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                    point(CGPoint(x: 32 + direction * (8.1 + x), y: 28.9 + y))
                }
                var eye = Path()
                eye.move(to: eyePoint(-4.25, 1.75))
                eye.addCurve(to: eyePoint(4.35, -2.1), control1: eyePoint(-3.6, -0.7), control2: eyePoint(-0.5, -3.1))
                eye.addCurve(to: eyePoint(-4.25, 1.75), control1: eyePoint(3.6, 0.6), control2: eyePoint(0.2, 3.15))
                eye.closeSubpath()
                context.fill(eye, with: .color(eyes))
            }
            if glasses {
                var frames = Path()
                for x in [17.0, 34.0] {
                    let origin = point(CGPoint(x: x, y: 24))
                    frames.addRoundedRect(
                        in: CGRect(origin: origin, size: CGSize(width: 13 * scale, height: 10 * scale)),
                        cornerSize: CGSize(width: 2 * scale, height: 2 * scale)
                    )
                }
                frames.move(to: point(CGPoint(x: 30, y: 27)))
                frames.addLine(to: point(CGPoint(x: 34, y: 27)))
                context.stroke(frames, with: .color(Color(wolfpackRGB: 0x142E39)), lineWidth: 2.3 * scale)
            }
        }
        .accessibilityHidden(true)
    }
}

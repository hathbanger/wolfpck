import UIKit

/// Static 64-unit portrait used by native notifications. Color and contour come
/// from the desktop appearance generator; markings and eyewear match drawWolf.
public enum WolfpackPortrait {
    public static func png(portrait: Int, color: String, pattern: String, glasses: String) -> Data? {
        let poses: [(cheek: CGFloat, ear: CGFloat, chin: CGFloat)] = [
            (0.96, 0.9, -0.5), (1.04, -0.7, -0.8), (0.98, 0.2, 0.7), (1, 0, 0),
        ]
        guard poses.indices.contains(portrait), let colors = DesktopAppearance.wolfColors[color], color != "ink",
              pattern == "solid" || pattern == "freckles" || markings[pattern] != nil,
              ["none", "round", "square", "aviator"].contains(glasses) else { return nil }
        let pose = poses[portrait]
        func contour(depth: CGFloat) -> CGPath {
            func point(_ p: CGPoint) -> CGPoint {
                CGPoint(x: 32 + (p.x - 32) * pose.cheek,
                        y: p.y - max(0, (21 - p.y) / 18) * pose.ear + max(0, (p.y - 36) / 25) * pose.chin + depth * 1.05)
            }
            func mirror(_ p: CGPoint) -> CGPoint { point(CGPoint(x: 64 - p.x, y: p.y)) }
            let path = CGMutablePath()
            let crown = DesktopAppearance.crown
            let side = DesktopAppearance.side
            path.move(to: point(crown))
            for (a, b, end) in side { path.addCurve(to: point(end), control1: point(a), control2: point(b)) }
            for i in side.indices.reversed() {
                let (a, b, _) = side[i]
                path.addCurve(to: mirror(i > 0 ? side[i - 1].2 : crown), control1: mirror(b), control2: mirror(a))
            }
            path.closeSubpath()
            return path
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: 192, height: 192), format: format).pngData { output in
            let ctx = output.cgContext
            ctx.scaleBy(x: 3, y: 3)
            let front = contour(depth: 0)
            ctx.setFillColor(paint(colors[1]))
            ctx.addPath(contour(depth: 1))
            ctx.fillPath()
            ctx.setFillColor(paint(colors[0]))
            ctx.addPath(front)
            ctx.fillPath()
            ctx.saveGState()
            ctx.addPath(front)
            ctx.clip()
            ctx.setFillColor(paint(colors[1]))
            ctx.setAlpha(0.78)
            if pattern == "freckles" {
                for (x, y, r): (CGFloat, CGFloat, CGFloat) in [(17,34,2.4), (23,37,1.8), (15,40,1.4), (47,34,2.4), (41,37,1.8), (49,40,1.4)] {
                    ctx.fillEllipse(in: CGRect(x: x-r, y: y-r, width: 2*r, height: 2*r))
                }
            } else {
                for points in markings[pattern, default: []] {
                    ctx.addLines(between: points.map { CGPoint(x: $0.0, y: $0.1) })
                    ctx.closePath()
                    ctx.fillPath()
                }
            }
            ctx.restoreGState()
            ctx.setFillColor(paint(colors[2]))
            for direction: CGFloat in [-1, 1] {
                func eye(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: 32 + direction * (8.1 + x), y: 28.9 + y) }
                ctx.move(to: eye(-4.25, 1.75))
                ctx.addCurve(to: eye(4.35, -2.1), control1: eye(-3.6, -0.7), control2: eye(-0.5, -3.1))
                ctx.addCurve(to: eye(-4.25, 1.75), control1: eye(3.6, 0.6), control2: eye(0.2, 3.15))
                ctx.closePath()
                ctx.fillPath()
            }
            if glasses != "none" { drawGlasses(ctx, glasses) }
        }
    }

    private static func paint(_ rgb: UInt32) -> CGColor {
        UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: 1).cgColor
    }

    private static func drawGlasses(_ ctx: CGContext, _ style: String) {
        ctx.setStrokeColor(paint(0x232128))
        ctx.setLineWidth(2.2)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        ctx.move(to: CGPoint(x: 16.5, y: 28))
        ctx.addLine(to: CGPoint(x: 13, y: 26))
        ctx.move(to: CGPoint(x: 47.5, y: 28))
        ctx.addLine(to: CGPoint(x: 51, y: 26))
        ctx.move(to: CGPoint(x: 30, y: 28))
        ctx.addQuadCurve(to: CGPoint(x: 34, y: 28), control: CGPoint(x: 32, y: 26))
        ctx.strokePath()
        for x: CGFloat in [23, 41] {
            switch style {
            case "round":
                ctx.addEllipse(in: CGRect(x: x - 7, y: 22.5, width: 14, height: 13))
            case "square":
                ctx.addPath(CGPath(roundedRect: CGRect(x: x - 7, y: 23, width: 14, height: 12),
                                   cornerWidth: 2, cornerHeight: 2, transform: nil))
            default:
                ctx.move(to: CGPoint(x: x - 7, y: 24))
                ctx.addLine(to: CGPoint(x: x + 7, y: 24))
                ctx.addCurve(to: CGPoint(x: x, y: 36), control1: CGPoint(x: x + 7, y: 31), control2: CGPoint(x: x + 3, y: 37))
                ctx.addCurve(to: CGPoint(x: x - 7, y: 24), control1: CGPoint(x: x - 5, y: 36), control2: CGPoint(x: x - 7, y: 30))
                ctx.closePath()
            }
            ctx.strokePath()
        }
    }

    private static let markings: [String: [[(CGFloat, CGFloat)]]] = [
        "band": [[(2,31),(56,4),(61,12),(6,42)]],
        "blaze": [[(24,8),(36,8),(31,21),(36,20),(27,37),(29,24),(24,25)]],
        "chevrons": [[(5,35),(32,44),(59,35),(56,41),(32,50),(7,41)], [(12,47),(32,54),(52,47),(49,53),(32,60),(14,53)]],
        "patch": [[(4,9),(26,14),(30,31),(24,42),(7,38)]],
        "stripes": [[(3,31),(23,37),(21,41),(3,37)], [(9,42),(25,46),(24,50),(9,48)], [(61,31),(41,37),(43,41),(61,37)], [(55,42),(39,46),(40,50),(55,48)]],
        "ruff": [[(2,33),(18,39),(32,49),(46,39),(62,33),(62,64),(2,64)]],
        "diamond": [[(32,10),(39,18),(32,25),(25,18)]],
        "saddle": [[(1,1),(63,1),(63,29),(47,20),(39,20),(32,29),(25,20),(17,20),(1,29)]],
    ]
}

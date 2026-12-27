import SwiftUI
import UIKit

/// A short burst that plays once over the window and never takes touches. Reduce Motion shows a still badge instead.
///
/// Core Animation plays the whole burst, so the chat does no work while it runs.
@MainActor enum ChatCelebration {
    static let duration = 1.6

    struct Piece {
        let angle, speed, spin, size: Double
        let color: Int
    }

    /// Spread evenly with a fixed wobble, so every burst looks full.
    static let pieces: [Piece] = (0..<44).map { index in
        let wobble = Double((index * 37) % 11) / 11
        return Piece(angle: -.pi * (0.12 + 0.76 * (Double(index) + wobble) / 44), speed: 0.62 + 0.5 * wobble,
                     spin: (index.isMultiple(of: 2) ? 1 : -1) * (3 + 5 * wobble), size: 7 + 5 * wobble, color: index % 5)
    }

    /// Where a piece is, as a share of the view, with the burst starting low in the middle.
    static func position(_ piece: Piece, at time: Double) -> CGPoint {
        CGPoint(x: 0.5 + cos(piece.angle) * piece.speed * time * 0.75,
                y: 0.78 + sin(piece.angle) * piece.speed * time * 1.15 + 0.62 * time * time)
    }

    static func play(palette: WolfpackPalette) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let window = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow else { return }
        play(in: window, colors: [palette.accent, .yellow, .pink, .mint, .orange].map { UIColor($0) },
             still: UIAccessibility.isReduceMotionEnabled)
    }

    static func play(in host: UIView, colors: [UIColor], still: Bool) {
        let stage = UIView(frame: host.bounds)
        stage.isUserInteractionEnabled = false
        stage.accessibilityElementsHidden = true
        if still { addBadge(to: stage) } else { addBurst(to: stage, colors: colors) }
        host.addSubview(stage)
        Task {
            try? await Task.sleep(for: .seconds(duration))
            stage.removeFromSuperview()
        }
    }

    private static func addBadge(to stage: UIView) {
        let badge = UILabel(frame: CGRect(x: 0, y: 0, width: 104, height: 104))
        badge.text = "🎉"
        badge.font = .systemFont(ofSize: 56)
        badge.textAlignment = .center
        badge.backgroundColor = .secondarySystemBackground
        badge.layer.cornerRadius = 52
        badge.clipsToBounds = true
        badge.center = CGPoint(x: stage.bounds.midX, y: stage.bounds.midY)
        stage.addSubview(badge)
    }

    private static func addBurst(to stage: UIView, colors: [UIColor]) {
        let size = stage.bounds.size, steps = 24
        for piece in pieces {
            let paper = CALayer()
            paper.bounds = CGRect(x: 0, y: 0, width: piece.size, height: piece.size * 0.66)
            paper.cornerRadius = 2
            paper.backgroundColor = colors[piece.color].resolvedColor(with: stage.traitCollection).cgColor
            paper.opacity = 0
            let path = CAKeyframeAnimation(keyPath: "position")
            path.values = (0...steps).map { step in
                let spot = position(piece, at: duration * Double(step) / Double(steps))
                return CGPoint(x: spot.x * size.width, y: spot.y * size.height)
            }
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0
            spin.toValue = piece.spin * duration
            let fade = CAKeyframeAnimation(keyPath: "opacity")
            fade.values = [1, 1, 0]
            fade.keyTimes = [0, NSNumber(value: 1 - 0.5 / duration), 1]
            let burst = CAAnimationGroup()
            burst.animations = [path, spin, fade]
            burst.duration = duration
            stage.layer.addSublayer(paper)
            paper.add(burst, forKey: "burst")
        }
    }
}

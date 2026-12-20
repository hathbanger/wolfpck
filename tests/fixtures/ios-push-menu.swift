import Foundation

@main
struct PushMenuChecks {
    static func main() {
        let width: CGFloat = 402
        var motion = PushMenuMotion()
        motion.begin(translation: 0, width: width)
        motion.track(translation: 190, width: width)
        precondition(abs(motion.progress - 190 / width) < 0.00001, "physical fraction follows finger")
        precondition(motion.release(translation: 190, velocity: 15, width: width) == false, "below viewport half cancels")
        precondition(motion.release(translation: 210, velocity: 15, width: width) == true, "past viewport half commits")
        motion = PushMenuMotion()
        motion.begin(translation: 0, width: width)
        precondition(motion.release(translation: 80, velocity: 900, width: width) == true, "intentional right fling")
        precondition(motion.release(translation: 10, velocity: 1300, width: width) == false, "tiny noise does not fling")
        motion = PushMenuMotion(open: true)
        motion.begin(translation: 0, width: width)
        precondition(motion.release(translation: -210, velocity: -15, width: width) == false, "full width inward half closes")

        motion = PushMenuMotion()
        motion.begin(translation: 0, width: width)
        motion.track(translation: 230, width: width)
        precondition(motion.settle(open: true, velocity: 100, width: width, now: 1, reduceMotion: false) == nil)
        precondition(motion.tick(at: 1.07) == nil)
        let before = motion.progress
        precondition(before > 230 / width && before < 1, "spring visibly in flight")
        motion.begin(translation: -12, width: width)
        precondition(abs(motion.progress - before) < 0.00001, "regrab starts where the screen was drawn")
        motion.track(translation: -95, width: width)
        precondition(abs(motion.progress - (before - 83 / width)) < 0.00001, "reverse is continuous")
        precondition(motion.release(translation: -250, velocity: -400, width: width) == false, "regrab closes")
        precondition(motion.settle(open: false, velocity: -400, width: width, now: 2, reduceMotion: false) == nil)
        precondition(motion.tick(at: 2.5) == false && motion.progress == 0 && !motion.isMoving, "endpoint settles exactly")
        precondition(motion.release(translation: 40, velocity: 100, width: width) == nil, "stale UIKit callback ignored")
        precondition(motion.settle(open: true, velocity: 0, width: width, now: 3, reduceMotion: true) == true && motion.progress == 1, "Reduce Motion immediately shows full menu")
        // A selected conversation is already prepared offscreen. If drag eligibility
        // changes mid-close, settle the accepted destination instead of resetting
        // to the old semantic menu route. A still-tracking pan has no accepted endpoint.
        precondition(motion.settle(open: false, velocity: 0, width: width, now: 4, reduceMotion: false) == nil)
        precondition(motion.tick(at: 4.04) == nil && motion.isSettling)
        precondition(motion.tick(at: 4.04, reduceMotion: true) == false && motion.progress == 0 && !motion.isMoving, "inactive scene completes accepted close")
        motion.begin(translation: 25, width: width)
        precondition(motion.tick(at: 4.1, reduceMotion: true) == nil && motion.isMoving, "raw pan has no endpoint to commit")
        print("6 push-menu checks passed")
    }
}

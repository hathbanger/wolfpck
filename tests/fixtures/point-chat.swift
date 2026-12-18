import AppKit
import ApplicationServices

let args = CommandLine.arguments.dropFirst()
if args.first == "ready", args.count == 6 {
    let input = Array(args)
    let point = CGPoint(x: Double(input[1])!, y: Double(input[2])!)
    let overlayPID = Int(input[3])!
    let fixturePID = Int(input[4])!
    let electronPID = Int(input[5])!
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let owners = windows.compactMap { window -> Int? in
        guard let bounds = window[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), rect.contains(point),
              (window[kCGWindowAlpha as String] as? Double ?? 0) > 0 else { return nil }
        return window[kCGWindowOwnerPID as String] as? Int
    }
    guard let overlay = owners.firstIndex(of: overlayPID),
          let fixture = owners.firstIndex(of: fixturePID), overlay + 1 == fixture,
          !owners[..<fixture].contains(electronPID) else {
        fputs("Unexpected window order at fixture: \(owners)\n", stderr)
        exit(3)
    }
    exit(0)
}
if args.first == "select", args.count == 3 {
    let input = Array(args)
    let at = CGPoint(x: Double(input[1])!, y: Double(input[2])!)
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.08)
    }
    exit(0)
}
if args.first == "drag" {
    let coords = args.dropFirst().compactMap(Double.init)
    guard coords.count == 4 else { exit(2) }
    let start = CGPoint(x: coords[0], y: coords[1])
    let end = CGPoint(x: coords[2], y: coords[3])
    func post(_ type: CGEventType, _ at: CGPoint) {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.06)
    }
    post(.mouseMoved, start)
    post(.leftMouseDown, start)
    for step in 1...8 {
        let t = Double(step) / 8
        post(.leftMouseDragged, CGPoint(x: start.x + t * (end.x - start.x), y: start.y + t * (end.y - start.y)))
    }
    post(.leftMouseUp, end)
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.finishLaunching()
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 340, height: 240),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Point Chat Fixture"
window.level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue - 1)
// Keep the proof clear of macOS notifications and the capture HUD.
let screen = NSScreen.screens.first!.visibleFrame
window.setFrameOrigin(NSPoint(x: screen.minX + 80, y: screen.minY + 140))
let button = NSButton(frame: NSRect(x: 100, y: 95, width: 140, height: 50))
button.title = "Fixture key 8"
window.contentView?.addSubview(button)
DispatchQueue.global().async {
    while readLine() != nil {
        DispatchQueue.main.async {
            app.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            let r = window.convertToScreen(button.frame)
            let top = CGDisplayBounds(CGMainDisplayID()).height
            print("\(r.midX) \(top - r.midY)")
            fflush(stdout)
        }
    }
}
print("Ready")
fflush(stdout)
app.run()

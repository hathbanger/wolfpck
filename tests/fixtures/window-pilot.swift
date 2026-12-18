import AppKit
import ApplicationServices

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}

if CommandLine.arguments.count == 6, CommandLine.arguments[1] == "review",
   let pid = Int32(CommandLine.arguments[2]) {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.3)
    let expectedWindow = CommandLine.arguments[3]
    let button = CommandLine.arguments[4]
    let press = CommandLine.arguments[5] == "press"
    let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    for window in windows where attribute(window, kAXTitleAttribute) as? String == "Wolfpack · Mac window access" {
        var queue = [window]
        var correctFixture = false
        var control: AXUIElement?
        for _ in 0..<32 {
            guard let node = queue.popLast() else { break }
            let title = attribute(node, kAXTitleAttribute) as? String ?? ""
            let value = attribute(node, kAXValueAttribute) as? String ?? ""
            if [title, value].contains(where: { $0.contains(expectedWindow) }) { correctFixture = true }
            if attribute(node, kAXRoleAttribute) as? String == "AXButton", title == button { control = node }
            queue.append(contentsOf: attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [])
        }
        if correctFixture, let control,
           !press || AXUIElementPerformAction(control, kAXPressAction as CFString) == .success { exit(0) }
    }
    exit(2)
}

final class ScrollingContent: NSView {
    override var isFlipped: Bool { true }
}

final class PaintedControl: NSView {
    var clicked: (() -> Void)?

    override func draw(_ dirtyRect: NSRect) {
        NSColor(srgbRed:0.91,green:0.06,blue:0.62,alpha:1).setFill()
        bounds.fill()
    }

    override func mouseDown(with event: NSEvent) {}
    override func mouseUp(with event: NSEvent) { clicked?() }
}

final class FixtureWindow: NSWindow, NSTextFieldDelegate {
    let status: NSTextField
    let readback = NSTextField(labelWithString: "Empty editor")
    let scrollStatus = NSTextField(labelWithString: "At the top")
    let editor = NSTextField(string: "")
    let letter: String
    private var saves = 0

    init(_ letter: String, origin: NSPoint) {
        self.letter = letter
        status = NSTextField(labelWithString: "Unsaved in \(letter)")
        super.init(contentRect: NSRect(origin: origin, size: NSSize(width: 350, height: 380)),
                   styleMask: [.titled, .closable], backing: .buffered, defer: false)
        title = "Wolfpack Window Pilot Fixture \(letter)"
        let button = NSButton(title: "Save", target: self, action: #selector(save))
        let password = NSSecureTextField(string: "fixture-password-should-stay-private")
        password.placeholderString = "Fixture password"
        editor.setAccessibilityLabel("Fixture editor")
        editor.delegate = self
        editor.widthAnchor.constraint(equalToConstant: 240).isActive = true
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.widthAnchor.constraint(equalToConstant: 260).isActive = true
        scroll.heightAnchor.constraint(equalToConstant: 92).isActive = true
        scroll.documentView = ScrollingContent(frame: NSRect(x:0,y:0,width:240,height:600))
        scroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(forName:NSView.boundsDidChangeNotification,object:scroll.contentView,queue:.main) { [weak self] _ in
            self?.scrollStatus.stringValue = scroll.contentView.bounds.minY > 0 ? "Scrolled in \(letter)" : "At the top"
        }
        let painted = PaintedControl()
        painted.setAccessibilityElement(true)
        painted.setAccessibilityRole(.image)
        painted.setAccessibilityLabel("Painted target")
        painted.widthAnchor.constraint(equalToConstant: 70).isActive = true
        painted.heightAnchor.constraint(equalToConstant: 30).isActive = true
        painted.clicked = { [weak self] in self?.save() }
        let actions = NSStackView(views:[button,painted])
        actions.spacing = 16
        let stack = NSStackView(views: [status, editor, readback, scroll, scrollStatus, password, actions])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 28, left: 36, bottom: 28, right: 36)
        stack.spacing = 14
        contentView = stack
    }

    func controlTextDidChange(_ notification: Notification) {
        guard let editor = notification.object as? NSTextField else { return }
        readback.stringValue = "Editor: " + editor.stringValue
    }

    func resetEditor() {
        makeFirstResponder(nil)
        editor.stringValue = ""
        readback.stringValue = "Empty editor"
    }

    @objc func save() {
        saves += 1
        status.stringValue = "Saved in \(letter): \(saves)"
        print(status.stringValue)
        fflush(stdout)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.finishLaunching()
let visible = NSScreen.main!.visibleFrame
let first = FixtureWindow("A", origin: NSPoint(x: visible.minX + 30, y: max(visible.minY + 45,min(visible.midY,visible.maxY - 420))))
let second = FixtureWindow("B", origin: NSPoint(x: visible.minX + 410, y: visible.minY + 45))
func focus(_ window: FixtureWindow) {
    app.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
}
second.orderFront(nil)
focus(first)
print("Ready")
fflush(stdout)
DispatchQueue.global().async {
    while let command = readLine() {
        DispatchQueue.main.async {
            if command == "A" { focus(first) }
            if command == "B" { focus(second) }
            if command == "hide windows" {
                first.orderOut(nil)
                second.orderOut(nil)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    let active = NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid()
                    print(active && app.keyWindow == nil ? "Foreground without a window" : "Unexpected fixture focus")
                    fflush(stdout)
                }
            }
            if command == "reset A" { focus(first); first.resetEditor() }
        }
    }
    DispatchQueue.main.async { app.stop(nil) }
}
app.run()

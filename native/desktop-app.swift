import AppKit
import ApplicationServices
import CryptoKit
import QuartzCore

struct Element: Codable {
    let role: String
    let label: String
    let ref: String?
    let selected: Bool?
    let expanded: Bool?
    let composer: Bool?
}
struct Snapshot: Codable {
    let window: String
    let elements: [Element]
    let truncated: Bool
}

func emit(_ value: some Encodable) {
    guard let bytes = try? JSONEncoder().encode(value) else { exit(1) }
    FileHandle.standardOutput.write(bytes)
}

func fail(_ message: String, _ outcome: String = "setup_required") -> Never {
    emit(["outcome": outcome, "message": message])
    exit(0)
}

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}
func string(_ element: AXUIElement, _ key: String) -> String {
    attribute(element, key) as? String ?? ""
}
func rect(_ element: AXUIElement) -> CGRect? {
    var result = CGRect.zero
    guard let position = attribute(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let size = attribute(element, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID(),
          AXValueGetValue(position as! AXValue, .cgPoint, &result.origin),
          AXValueGetValue(size as! AXValue, .cgSize, &result.size),
          !result.isEmpty, !result.isInfinite else { return nil }
    return result
}
func pressable(_ element: AXUIElement) -> Bool {
    var names: CFArray?
    return attribute(element, kAXEnabledAttribute) as? Bool == true
        && AXUIElementCopyActionNames(element, &names) == .success
        && (names as? [String])?.contains(kAXPressAction) == true
}

func pointedContext(at point: CGPoint) -> Never {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.7)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success, let hit else {
        fail("No accessible item at that spot. Try another item or select a screen region.", "failed")
    }
    var pid: pid_t = 0
    guard AXUIElementGetPid(hit, &pid) == .success, let app = NSRunningApplication(processIdentifier: pid), let name = app.localizedName else {
        fail("The selected item is unavailable.", "failed")
    }
    let privateRoles: Set<String> = ["AXSecureTextField", "AXPasswordField"]
    let textRoles: Set<String> = ["AXStaticText", "AXHeading", "AXLink"]
    var target = hit
    var candidates: [AXUIElement] = []
    for _ in 0..<8 {
        let role = string(target, kAXRoleAttribute)
        if privateRoles.contains(role) || privateRoles.contains(string(target, kAXSubroleAttribute)) {
            fail("That field is protected. Choose another item.", "denied")
        }
        candidates.append(target)
        guard let parent = attribute(target, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
        target = parent as! AXUIElement
    }
    for candidate in candidates.prefix(4) {
        let role = string(candidate, kAXRoleAttribute)
        let labels = [
            string(candidate, kAXTitleAttribute),
            string(candidate, kAXDescriptionAttribute),
            textRoles.contains(role) ? string(candidate, kAXValueAttribute) : "",
        ]
        if let label = labels.first(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
            emit(["app": String(name.prefix(100)), "role": role, "label": String(label.prefix(800))])
            exit(0)
        }
    }
    fail("That item has no accessible label. Try another item or select a screen region.", "failed")
}

final class PointWindow: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class PointView: NSView {
    var capture: ((CGPoint) -> Void)?
    override var acceptsFirstResponder: Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
    override func mouseDown(with event: NSEvent) {
        if let point = event.cgEvent?.location { capture?(point) }
    }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { emit(["outcome": "cancelled"]); exit(0) }
        if event.keyCode == 36, let point = CGEvent(source: nil)?.location { capture?(point) }
    }
}

func pickPoint() -> Never {
    let picker = NSApplication.shared
    picker.setActivationPolicy(.accessory)
    picker.finishLaunching()
    var overlays: [NSWindow] = []
    let mouse = NSEvent.mouseLocation
    for screen in NSScreen.screens {
        let window = PointWindow(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false, screen: nil)
        window.setFrame(screen.frame, display: false)
        window.level = .screenSaver
        window.hidesOnDeactivate = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        window.backgroundColor = NSColor.black.withAlphaComponent(0.13)
        window.isOpaque = false
        window.hasShadow = false
        let view = PointView()
        window.contentView = view
        view.capture = { point in
            overlays.forEach { $0.orderOut(nil) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { pointedContext(at: point) }
        }
        if screen.frame.contains(mouse) {
            let hint = NSTextField(labelWithString: "Point & Chat   ·   Click an item to add it to your draft   ·   Esc to cancel")
            hint.font = .systemFont(ofSize: 14, weight: .semibold)
            hint.textColor = .white
            let card = NSView()
            card.wantsLayer = true
            card.layer?.backgroundColor = NSColor(srgbRed: 0.15, green: 0.12, blue: 0.10, alpha: 0.96).cgColor
            card.layer?.cornerRadius = 16
            card.translatesAutoresizingMaskIntoConstraints = false
            hint.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(card)
            card.addSubview(hint)
            NSLayoutConstraint.activate([
                card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                card.topAnchor.constraint(equalTo: view.topAnchor, constant: 64),
                hint.topAnchor.constraint(equalTo: card.topAnchor, constant: 13),
                hint.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -13),
                hint.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 19),
                hint.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -19),
            ])
        }
        overlays.append(window)
        window.orderFrontRegardless()
    }
    guard let active = overlays.first(where: { $0.frame.contains(mouse) }) ?? overlays.first else {
        fail("No display is available.")
    }
    active.makeKeyAndOrderFront(nil)
    active.makeFirstResponder(active.contentView)
    picker.run()
    exit(0)
}

struct XConversation: Codable {
    let name: String
    let latest: String?
}
struct XInbox: Codable {
    let account: String
    let conversations: [XConversation]
    let truncated: Bool
}

func observeXChat(account: String) -> Never {
    guard account.range(of: "^[a-zA-Z0-9_]{1,15}$", options: .regularExpression) != nil else {
        fail("Supply the expected X account handle.", "denied")
    }
    guard let chrome = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first,
          !chrome.isHidden else {
        fail("Open the signed-in X Chat inbox in Google Chrome.")
    }

    let app = AXUIElementCreateApplication(chrome.processIdentifier)
    AXUIElementSetMessagingTimeout(app, 0.6)
    let deadline = ProcessInfo.processInfo.systemUptime + 9
    var remaining = 2400
    var truncated = false
    func children(_ node: AXUIElement) -> [AXUIElement] {
        attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }
    func label(_ node: AXUIElement, is text: String) -> Bool {
        string(node, kAXDescriptionAttribute) == text || string(node, kAXTitleAttribute) == text
    }
    func path(_ node: AXUIElement) -> String? {
        let value = attribute(node, kAXURLAttribute)
        guard let url = value as? URL ?? (value as? String).flatMap({ URL(string: $0) }),
              url.scheme == "https", url.host == "x.com", url.port == nil,
              url.user == nil, url.password == nil else { return nil }
        return url.path
    }
    func walk(_ node: AXUIElement, depth: Int = 0, visit: (AXUIElement) -> Bool) {
        guard depth < 40, remaining > 0, ProcessInfo.processInfo.systemUptime < deadline else {
            truncated = true
            return
        }
        remaining -= 1
        if visit(node) { children(node).forEach { walk($0, depth: depth + 1, visit: visit) } }
    }

    let windows = (attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []).filter {
        attribute($0, kAXMinimizedAttribute) as? Bool != true && rect($0) != nil
    }
    var pages: [AXUIElement] = []
    for window in windows {
        walk(window) { node in
            guard string(node, kAXRoleAttribute) == "AXWebArea" else { return true }
            if path(node) == "/i/chat" { pages.append(node) }
            return false
        }
    }
    guard pages.count == 1, let page = pages.first else {
        fail("Keep X Chat open as the selected tab in one Chrome window.")
    }

    var profile = false
    var accountMenu = false
    var list: AXUIElement?
    walk(page) { node in
        let role = string(node, kAXRoleAttribute)
        if role == "AXLink", label(node, is: "Profile"), path(node)?.lowercased() == "/" + account.lowercased() {
            profile = true
        }
        if role == "AXPopUpButton", label(node, is: "Account menu") { accountMenu = true }
        if role == "AXList", label(node, is: "Conversations") {
            list = node
            return false
        }
        return depthSafeRole(role)
    }
    guard profile, accountMenu else { fail("Could not verify the signed-in X account.", "denied") }
    guard let list else { fail("Open the unlocked X Chat conversation list and try again.") }

    func headerText(_ node: AXUIElement) -> String? {
        guard string(node, kAXRoleAttribute) == "AXGroup",
              let child = children(node).first,
              string(child, kAXRoleAttribute) == "AXStaticText" else { return nil }
        let value = string(child, kAXValueAttribute).trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty || value.count > 160 || value.contains("\n") ? nil : value
    }

    var seen = Set<String>()
    var rows: [XConversation] = []
    var unsupportedRow = false
    walk(list) { node in
        let items = children(node)
        guard let link = items.first,
              string(link, kAXRoleAttribute) == "AXLink",
              let thread = path(link), thread.hasPrefix("/i/chat/") else { return depthSafeRole(string(node, kAXRoleAttribute)) }
        guard !seen.contains(thread) else { return false }
        seen.insert(thread)
        // The link's accessible name includes the preview. Use the sibling row header only.
        let header = items.count == 3 ? (items.last.map(children) ?? []).filter {
            string($0, kAXRoleAttribute) == "AXGroup"
        } : []
        guard header.count >= 2, let name = headerText(header[0]) else {
            unsupportedRow = true
            return false
        }
        if rows.count < 50 {
            let candidate = headerText(header[1])
            let timePattern = #"^(?:[0-9]+[smhdwy]|[0-9]{1,2}:[0-9]{2}(?: [AP]M)?|[A-Za-z]{3} [0-9]{1,2}(?:, [0-9]{4})?|[0-9]{1,2}/[0-9]{1,2}(?:/[0-9]{2,4})?)$"#
            let latest = candidate.flatMap { $0.range(of: timePattern, options: .regularExpression) == nil ? nil : $0 }
            rows.append(XConversation(name: name, latest: latest))
        } else {
            truncated = true
        }
        return false
    }
    guard !rows.isEmpty else {
        fail("X Chat exposed no readable conversation rows. The inbox may be empty or the layout may have changed.", "failed")
    }
    emit(XInbox(account: account.lowercased(), conversations: rows, truncated: truncated || unsupportedRow))
    exit(0)
}

func depthSafeRole(_ role: String) -> Bool {
    !["AXTextField", "AXTextArea", "AXSecureTextField", "AXPasswordField", "AXStaticText", "AXImage"].contains(role)
}

struct ChromeFrame: Codable, Equatable {
    let x: CGFloat
    let y: CGFloat
    let width: CGFloat
    let height: CGFloat

    init(_ frame: CGRect) {
        x = frame.minX; y = frame.minY; width = frame.width; height = frame.height
    }
}

struct ChromeView: Codable, Equatable {
    let window: CGWindowID
    let frame: ChromeFrame
    let page: ChromeFrame
    let identity: String
    let tab: String?
    let target: String?
    let document: String?
    // Opaque AX identity only. Never return the focused element's value.
    let focus: String?

    func sameSurface(as other: ChromeView) -> Bool {
        window == other.window && frame == other.frame && page == other.page && identity == other.identity &&
            tab == other.tab && target == other.target && document == other.document
    }
}

struct ChromeInput: Decodable {
    let action: String
    let view: ChromeView?
    let x: CGFloat?
    let y: CGFloat?
    let text: String?
    let key: String?
    let delta: Int32?
    let approvalExpires: Double?
}

func chromeAXElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func findChromePage(_ node: AXUIElement, _ depth: Int = 0) -> AXUIElement? {
    let role = string(node, kAXRoleAttribute)
    if role == "AXWebArea" { return rect(node) == nil ? nil : node }
    guard depth < 10, ["AXWindow", "AXGroup", "AXSplitGroup", "AXScrollArea"].contains(role) else { return nil }
    let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
    for child in children {
        if let page = findChromePage(child, depth + 1) { return page }
    }
    return nil
}

func chromeSelectedTab(_ window: AXUIElement) -> AXUIElement? {
    let deadline = ProcessInfo.processInfo.systemUptime + 0.6
    var pending = [(window, 0)]
    var hashes = Set<CFHashCode>()
    var selected: AXUIElement?
    while let (node, depth) = pending.popLast() {
        guard depth < 14, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        let role = string(node, kAXRoleAttribute)
        if role == "AXRadioButton", string(node, kAXSubroleAttribute) == "AXTabButton" {
            let key = CFHash(node)
            guard hashes.insert(key).inserted, let isSelected = attribute(node, kAXSelectedAttribute) as? Bool else { return nil }
            if isSelected {
                guard selected == nil else { return nil }
                selected = node
            }
        } else if ["AXWindow", "AXGroup", "AXSplitGroup", "AXTabGroup", "AXScrollArea"].contains(role) {
            let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
            pending.append(contentsOf: children.map { ($0, depth + 1) })
        }
    }
    return selected
}

func chromeContains(_ node: AXUIElement, page: AXUIElement) -> Bool {
    var current = node
    for _ in 0..<18 {
        let role = string(current, kAXRoleAttribute)
        let subrole = string(current, kAXSubroleAttribute)
        if [role,subrole].contains("AXSecureTextField") || [role,subrole].contains("AXPasswordField") { return false }
        if CFEqual(current, page) { return true }
        guard let parent = chromeAXElement(attribute(current, kAXParentAttribute)) else { return false }
        current = parent
    }
    return false
}

func chromeXNavigation(_ hit: AXUIElement, _ page: AXUIElement) -> Bool {
    var node = hit
    let allowed: Set<String> = ["messages", "chat", "search", "new message", "back", "close", "cancel", "more",
                                "show more", "show replies", "following", "for you", "latest", "people", "media"]
    for _ in 0..<7 {
        if CFEqual(node, page) { return false }
        let role = string(node, kAXRoleAttribute)
        if ["AXTextField","AXTextArea","AXComboBox"].contains(role) { return true }
        if role == "AXButton" { return allowed.contains(string(node, kAXDescriptionAttribute).lowercased()) ||
            allowed.contains(string(node, kAXTitleAttribute).lowercased()) }
        if role == "AXLink", let location = attribute(node, kAXURLAttribute) as? URL,
           ["x.com","www.x.com","twitter.com","www.twitter.com"].contains(location.host ?? "") {
            return location.path.range(of: "^/(?:settings|account|login|logout|oauth|payments|billing|i/(?:flow|oauth2|payments))(?:/|$)",
                                       options: [.regularExpression,.caseInsensitive]) == nil
        }
        guard let parent = chromeAXElement(attribute(node, kAXParentAttribute)) else { return false }
        node = parent
    }
    return false
}

func chromeControl() -> Never {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let request = try? JSONDecoder().decode(ChromeInput.self, from: data),
          let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first,
          !app.isHidden else { fail("Open the page you want to use in Google Chrome.") }
    let startedAt = ProcessInfo.processInfo.systemUptime
    let validatingImage = request.action == "validate_image"
    let readingBack = request.action == "readback" || validatingImage
    func isFrontmost() -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier }
    if readingBack && !isFrontmost() { fail("Bring the approved Chrome window to the front, then observe again.", "stale") }
    if validatingImage && !CGPreflightScreenCaptureAccess() { fail("Chrome Screen Recording is unavailable.", "stale") }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(ax, 0.6)
    AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    guard let window = chromeAXElement(attribute(ax, kAXFocusedWindowAttribute)),
          let frame = rect(window), let page = findChromePage(window), let pageBounds = rect(page) else {
        fail("Select a visible webpage in Chrome and try again.")
    }
    let url = attribute(page, kAXURLAttribute)
    guard let address = url as? URL ?? (url as? String).flatMap({ URL(string: $0) }),
          ["http","https"].contains(address.scheme ?? ""), address.user == nil, address.password == nil else {
        fail("Select a regular webpage in Chrome and try again.")
    }
    let isX = ["x.com","www.x.com","twitter.com","www.twitter.com"].contains(address.host?.lowercased() ?? "")
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
    let matches = windows.compactMap { row -> CGWindowID? in
        guard row[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
              row[kCGWindowLayer as String] as? Int == 0,
              let raw = row[kCGWindowBounds as String] as? [String:Any],
              let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary),
              abs(bounds.minX - frame.minX) <= 1, abs(bounds.minY - frame.minY) <= 1,
              abs(bounds.width - frame.width) <= 1, abs(bounds.height - frame.height) <= 1 else { return nil }
        return row[kCGWindowNumber as String] as? CGWindowID
    }
    let area = pageBounds.intersection(frame)
    guard matches.count == 1, let id = matches.first, !area.isNull, area.width > 30, area.height > 30 else {
        fail("Chrome’s page area could not be located. Restore the window and try again.")
    }
    let identity = SHA256.hash(data: Data((address.absoluteString + "\n" + string(window, kAXTitleAttribute)).utf8))
        .map { String(format: "%02x", $0) }.joined()
    let selectedTab = chromeSelectedTab(window)
    let tabKey = selectedTab.map { "\(app.processIdentifier)\n\(id)\n\(CFHash($0))" }
    let tab = tabKey.map {
        SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    let target = tabKey.map {
        SHA256.hash(data: Data(($0 + "\n" + address.absoluteString).utf8))
            .map { String(format: "%02x", $0) }.joined()
    }
    func pageFocus() -> AXUIElement? {
        guard let focus = chromeAXElement(attribute(ax, kAXFocusedUIElementAttribute)),
              chromeContains(focus, page: page) else { return nil }
        return focus
    }
    let focus = pageFocus()
    // The AX document identity also guards against a replacement at the same URL.
    let view = ChromeView(window: id, frame: ChromeFrame(frame), page: ChromeFrame(area), identity: identity,
                          tab: tab, target: target, document: String(CFHash(page)), focus: focus.map { String(CFHash($0)) })
    func hasWindowFocus() -> Bool {
        guard isFrontmost(), let focused = chromeAXElement(attribute(ax, kAXFocusedWindowAttribute)) else { return false }
        return CFEqual(focused, window) && isFrontmost()
    }
    if readingBack && !hasWindowFocus() { fail("Chrome focus changed. Observe again.", "stale") }
    if request.action == "observe" || readingBack { emit(view); exit(0) }
    guard let approved = request.view, approved.sameSurface(as: view) else { fail("Chrome’s page moved or changed. Observe it again.", "stale") }
    if request.action == "activate" {
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        if app.activate(options: []) {
            let deadline = ProcessInfo.processInfo.systemUptime + 0.4
            repeat {
                if hasWindowFocus() { emit(["ok": true]); exit(0) }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
            } while ProcessInfo.processInfo.systemUptime < deadline
        }
        fail("Bring the approved Chrome window to the front, then observe again.", "stale")
    }
    guard isFrontmost() else {
        fail("Chrome is in the background. Bring the selected page to the front and observe again.", "stale")
    }
    if ["click","move","scroll"].contains(request.action) {
        guard let x = request.x, let y = request.y, x.isFinite, y.isFinite else { fail("Choose a point on the observed page.", "denied") }
        let point = CGPoint(x: x, y: y)
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.6)
        var hit: AXUIElement?
        guard area.contains(point),
              AXUIElementCopyElementAtPosition(system, Float(x), Float(y), &hit) == .success,
              let hit, chromeContains(hit, page: page) else {
            fail("That point is outside the visible Chrome page or is covered. Observe again.", "stale")
        }
        if isX && request.action == "click" && !chromeXNavigation(hit,page) {
            fail("Use Wolfpack’s X browser actions to review and submit posts or DMs.", "denied")
        }
        if request.action == "scroll" {
            guard let delta = request.delta, delta != 0, abs(Int(delta)) <= 2000,
                  let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -delta, wheel2: 0, wheel3: 0) else {
                fail("Choose a nonzero scroll amount between -2000 and 2000 pixels.", "denied")
            }
            event.location = point
            event.post(tap: .cghidEventTap)
        } else {
            let events: [CGEventType] = request.action == "click" ? [.mouseMoved, .leftMouseDown, .leftMouseUp] : [.mouseMoved]
            for kind in events {
                CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            }
        }
    } else if request.action == "type" || request.action == "key" {
        guard let focus, approved.focus == view.focus, let selectedTab else {
            fail("Chrome’s focused control was not verified. Click the intended control and use its fresh observation.", "stale")
        }
        let keys: [String:CGKeyCode] = ["Tab":48,"Enter":36,"Escape":53,"Backspace":51,"Space":49,
                                      "ArrowLeft":123,"ArrowRight":124,"ArrowDown":125,"ArrowUp":126]
        let code: CGKeyCode
        let units: [UInt16]
        if request.action == "key", let key = request.key, let keyCode = keys[key] {
            if isX && ["Enter","Space"].contains(key) {
                fail("Use Wolfpack’s X browser actions to submit from X.", "denied")
            }
            code = keyCode
            units = []
        } else if request.action == "type", let text = request.text, !text.isEmpty, text.utf16.count <= 2000, !text.contains("\0") {
            if isX && text.contains(where: \.isNewline) { fail("Use Wolfpack’s X browser actions to enter multiline messages.", "denied") }
            guard ["AXTextField","AXTextArea","AXComboBox"].contains(string(focus, kAXRoleAttribute)) else {
                fail("Click a text field in Chrome before typing.", "stale")
            }
            // One Unicode key-down carries the full UTF-16 payload. A busy renderer
            // can keep AX focus stale while queued batches reach a different editor.
            code = 0
            units = Array(text.utf16)
        } else { fail("Supply a supported key or up to 2,000 characters.", "denied") }
        guard CGPreflightPostEventAccess() else {
            fail("macOS did not allow Chrome keyboard input. Check Wolfpack’s Accessibility access.")
        }
        func stillFocused() -> Bool {
            // The initial scan uniquely identified the selected tab. Re-read that
            // exact tab, and verify that the focus still belongs to the exact page;
            // do not enumerate other tabs or document branches again.
            guard isFrontmost(), let currentWindow = chromeAXElement(attribute(ax, kAXFocusedWindowAttribute)),
                  CFEqual(currentWindow, window), rect(currentWindow) == frame,
                  attribute(selectedTab, kAXSelectedAttribute) as? Bool == true,
                  rect(page) == pageBounds else { return false }
            let url = attribute(page, kAXURLAttribute)
            guard (url as? URL ?? (url as? String).flatMap { URL(string: $0) }) == address,
                  let checkedFocus = pageFocus(), CFEqual(checkedFocus, focus),
                  let finalWindow = chromeAXElement(attribute(ax, kAXFocusedWindowAttribute)),
                  CFEqual(finalWindow, window),
                  let finalFocus = chromeAXElement(attribute(ax, kAXFocusedUIElementAttribute)),
                  CFEqual(finalFocus, focus), isFrontmost() else { return false }
            return true
        }
        func approvalCurrent() -> Bool {
            // Older brokers omit the deadline; the helper still has a bounded runtime.
            request.approvalExpires.map { Date().timeIntervalSince1970 * 1000 < $0 } ?? true
        }
        let postingDeadline = startedAt + (request.action == "type" ? 12 : 6)
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
            fail("macOS could not create the keyboard events. No input was posted.", "failed")
        }
        let modifiers: CGEventFlags = [.maskAlphaShift, .maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn, .maskNumericPad]
        down.flags.subtract(modifiers)
        up.flags.subtract(modifiers)
        if !units.isEmpty { down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        // Revalidate immediately before the only pair. Keep key-up on the same
        // PID; never queue another payload or fall back to global input.
        guard approvalCurrent(), ProcessInfo.processInfo.systemUptime < postingDeadline, stillFocused(),
              approvalCurrent(), ProcessInfo.processInfo.systemUptime < postingDeadline else {
            fail("Chrome’s keyboard target could not be revalidated. No input was posted.", "stale")
        }
        down.postToPid(app.processIdentifier)
        up.postToPid(app.processIdentifier)
        // A one-shot sender can exit before Chrome takes the pair. This bounded
        // drain is not a receiving acknowledgment. Never retry or send a suffix.
        Thread.sleep(forTimeInterval: 0.065)
        emit(["keyboardDelivery": units.isEmpty ? "unverified" : "possibly_partial"])
        exit(0)
    } else { fail("Unsupported Chrome action.", "denied") }
    emit(["ok": true])
    exit(0)
}

// Keep Accessibility objects in one short-lived local process so a
// new window with the same title or bounds cannot inherit a reviewed control.
let windowEditors: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
let windowControls: Set<String> = [
    "AXButton", "AXCheckBox", "AXDisclosureTriangle", "AXLink", "AXMenuButton", "AXPopUpButton",
    "AXRadioButton", "AXScrollArea", "AXSegmentedControl", "AXSlider", "AXSwitch", "AXTab"
]
let windowProtectedRoles: Set<String> = ["AXSecureTextField", "AXPasswordField"]
let windowKeyCodes: [String: CGKeyCode] = [
    "Tab": 48, "Shift+Tab": 48, "Enter": 36, "Escape": 53, "Space": 49, "Backspace": 51,
    "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126, "PageUp": 116, "PageDown": 121,
    "Command+A": 0, "Command+F": 3, "Command+Z": 6
]

func windowAppEligible(_ app: NSRunningApplication, requested: String) -> Bool {
    guard let id = app.bundleIdentifier else { return false }
    if requested != "frontmost" { return id == requested }
    if id == "app.wolfpack.window-pilot-fixture" { return true }
    let restricted = [
        "local.wolfpack.desktop", "com.github.electron", "com.apple.systempreferences", "com.apple.securityagent",
        "com.apple.loginwindow", "com.apple.keychainaccess", "com.apple.passwords", "com.apple.terminal", "com.googlecode.iterm2",
        "dev.warp.warp-stable", "com.mitchellh.ghostty", "com.apple.safari", "com.apple.safaritechnologypreview",
        "com.google.chrome", "org.chromium.chromium", "com.microsoft.edgemac", "org.mozilla.firefox",
        "com.brave.browser", "company.thebrowser.browser", "com.operasoftware.opera", "com.vivaldi.vivaldi"
    ]
    let identifier = id.lowercased()
    return app.activationPolicy == .regular && !restricted.contains(where:{ identifier == $0 || identifier.hasPrefix($0 + ".") }) &&
        !identifier.contains("wolfpack") && !identifier.contains("1password")
}

func windowProtected(_ node: AXUIElement) -> Bool {
    windowProtectedRoles.contains(string(node,kAXRoleAttribute)) || windowProtectedRoles.contains(string(node,kAXSubroleAttribute))
}

struct WindowPilotTarget {
    let app: NSRunningApplication
    let window: AXUIElement
    let bounds: CGRect

    static func focused() -> WindowPilotTarget? {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != getpid() else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.3)
        guard let window = chromeAXElement(attribute(ax, kAXFocusedWindowAttribute)),
              let bounds = rect(window), attribute(window, kAXMinimizedAttribute) as? Bool != true else { return nil }
        return WindowPilotTarget(app: app, window: window, bounds: bounds)
    }

    func stillFocused() -> Bool {
        guard let current = Self.focused() else { return false }
        return current.app.processIdentifier == app.processIdentifier && CFEqual(window, current.window)
    }

    func contains(_ node: AXUIElement) -> Bool {
        let declaredWindow = chromeAXElement(attribute(node, kAXWindowAttribute))
        var current: AXUIElement? = node
        for _ in 0..<18 {
            guard let item = current else { return declaredWindow.map { CFEqual($0, window) } ?? false }
            guard !windowProtected(item) else { return false }
            if CFEqual(item, window) { return true }
            current = chromeAXElement(attribute(item, kAXParentAttribute))
        }
        return false
    }

    func focus() -> AXUIElement? {
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.3)
        guard let node = chromeAXElement(attribute(ax, kAXFocusedUIElementAttribute)), contains(node) else { return nil }
        return node
    }

    func keyboardFocus() -> WindowPilotFocus {
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.3)
        guard let node = chromeAXElement(attribute(ax, kAXFocusedUIElementAttribute)) else { return .unavailable }
        // Never label a protected focus, including descendants of a secure editor.
        var ancestor: AXUIElement? = node
        for _ in 0..<18 {
            guard let item = ancestor else { break }
            if windowProtected(item) { return .protected }
            if CFEqual(item, window) { break }
            ancestor = chromeAXElement(attribute(item, kAXParentAttribute))
        }
        let role = string(node, kAXRoleAttribute)
        guard !role.isEmpty, contains(node) else { return .unavailable }
        // AXWindow does not identify a keyboard receiver inside the window.
        if CFEqual(node, window) { return .unavailable }
        guard let frame = rect(node), !frame.isEmpty else { return .unavailable }
        // Titles and descriptions name the receiver; never read its AXValue.
        let name = pilotLabel(node, role, includeValue:false)
        let label = !name.isEmpty ? name : windowEditors.contains(role) ? "Text editor" : pilotText(role,limit:40)
        return .control(WindowPilotControl(node:node, frame:frame, label:label, role:role, press:false))
    }

    func hit(_ point: CGPoint) -> AXUIElement? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.3)
        var element: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &element) == .success,
              let element, contains(element) else { return nil }
        return element
    }

    func captureID() -> CGWindowID? {
        guard let current = Self.focused(), CFEqual(current.window,window),
              current.app.processIdentifier == app.processIdentifier else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 0.3)
        if let focus = chromeAXElement(attribute(ax,kAXFocusedUIElementAttribute)), windowProtected(focus) { return nil }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
        let matches: [CGWindowID] = windows.compactMap { row in
            guard row[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier,
                  row[kCGWindowLayer as String] as? Int == 0,
                  let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let raw = row[kCGWindowBounds as String] as? [String:NSNumber],
                  let frame = CGRect(dictionaryRepresentation: raw as CFDictionary),
                  abs(frame.minX-current.bounds.minX)<1.5, abs(frame.minY-current.bounds.minY)<1.5,
                  abs(frame.width-current.bounds.width)<1.5, abs(frame.height-current.bounds.height)<1.5 else { return nil }
            return id
        }
        return matches.count == 1 ? matches.first : nil
    }

    func imageTargetFailure() -> String {
        guard let current = Self.focused() else { return "stale" }
        return current.app.processIdentifier != app.processIdentifier || !CFEqual(window,current.window)
            ? "image_focus_changed" : "stale"
    }

    func imageWindowFailure(_ id: CGWindowID, bounds: CGRect) -> String? {
        guard captureID() == id, let currentBounds = rect(window) else { return imageTargetFailure() }
        return currentBounds == bounds ? nil : "image_geometry_changed"
    }
}

struct WindowPilotControl {
    let node: AXUIElement
    let frame: CGRect
    let label: String
    let role: String
    let press: Bool
    var editor: Bool { windowEditors.contains(role) }

    func unchanged() -> Bool {
        rect(node) == frame && string(node, kAXRoleAttribute) == role &&
            pilotControlLabel(node, role) == label && isVisible()
    }

    func isVisible() -> Bool {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.3)
        var element: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(frame.midX), Float(frame.midY), &element) == .success else { return false }
        for _ in 0..<6 {
            guard let hit = element else { return false }
            if CFEqual(hit, node) { return true }
            element = chromeAXElement(attribute(hit, kAXParentAttribute))
        }
        return false
    }
}

enum WindowPilotFocus {
    case unavailable, protected
    case control(WindowPilotControl)

    func info(_ controls: [WindowPilotControl]) -> WindowFocusInfo {
        switch self {
        case .unavailable: return WindowFocusInfo(status:"unavailable")
        case .protected: return WindowFocusInfo(status:"protected")
        case .control(let target):
            let index = controls.firstIndex { CFEqual($0.node, target.node) }
            return WindowFocusInfo(status:"focused", number:index.map { $0 + 1 },
                                   label:target.label, role:pilotText(target.role,limit:40))
        }
    }

    func refusal(current: WindowPilotFocus) -> String? {
        if case .protected = current { return "focus_denied" }
        switch (self,current) {
        case (.control(let observed),.control(let live)):
            return CFEqual(observed.node,live.node) && observed.role == live.role &&
                observed.label == live.label && observed.frame == live.frame ? nil : "focus_stale"
        case (.protected,_), (.unavailable,.unavailable): return "focus_denied"
        default: return "focus_stale"
        }
    }
}

struct WindowFocusInfo: Encodable {
    let status: String
    var number: Int? = nil
    var label: String? = nil
    var role: String? = nil
}

func pilotText(_ value: String, limit: Int) -> String {
    String(decoding:value.utf16.prefix(limit),as:UTF16.self)
}

func pilotLabel(_ node: AXUIElement, _ role: String, includeValue: Bool = true) -> String {
    let keys = [kAXTitleAttribute, kAXDescriptionAttribute] + (includeValue && ["AXStaticText","AXHeading"].contains(role) ? [kAXValueAttribute] : [])
    for key in keys {
        let value = string(node, key).trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty { return pilotText(value,limit:200) }
    }
    return ""
}

func pilotControlLabel(_ node: AXUIElement, _ role: String) -> String {
    let label = pilotLabel(node,role)
    if !label.isEmpty { return label }
    if windowEditors.contains(role) { return "Text editor" }
    return role == "AXScrollArea" ? "Scroll area" : "Unlabelled control"
}

func pilotControls(_ target: WindowPilotTarget) -> (buttons: [WindowPilotControl], text: [String], complete: Bool, scrollCount: Int) {
    let deadline = ProcessInfo.processInfo.systemUptime + 1.5
    var pending = [(target.window, target.bounds)]
    var buttons: [WindowPilotControl] = []
    var text: [String] = []
    var inspected = 0
    var complete = true
    var scrollCount = 0
    while let (node, clip) = pending.popLast() {
        guard inspected < 360, ProcessInfo.processInfo.systemUptime < deadline else { return (buttons, text, false, scrollCount) }
        inspected += 1
        let role = string(node, kAXRoleAttribute)
        if windowProtected(node) { continue }
        if role == "AXScrollArea" { scrollCount += 1 }
        let frame = rect(node)
        if let frame, clip.contains(frame) {
            if windowControls.contains(role) || windowEditors.contains(role) {
                if buttons.count == 48 { return (buttons, text, false, scrollCount) }
                buttons.append(WindowPilotControl(node: node, frame: frame,
                    label: pilotControlLabel(node,role),
                    role: role, press: pressable(node)))
            } else if (role == "AXStaticText" || role == "AXHeading") && text.count < 48 {
                let label = pilotLabel(node, role)
                if !label.isEmpty { text.append(label) }
            }
        }
        let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
        let childClip = role == "AXScrollArea" ? clip.intersection(frame ?? clip) : clip
        if !childClip.isEmpty {
            let budget = 360 - inspected - pending.count
            if children.count > budget { complete = false }
            pending.append(contentsOf:children.prefix(budget).reversed().map { ($0, childClip) })
        }
    }
    return (buttons, text, complete, scrollCount)
}

// The review belongs to the helper, but the reviewed window must stay key.
final class WindowPilotReviewPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class WindowPilotReviewButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class WindowPilotReview: NSObject {
    var accepted: Bool?
    @objc func allow() { accepted = true }
    @objc func deny() { accepted = false }
}

func pilotReview(_ target: WindowPilotTarget, control: WindowPilotControl?, action: String = "observe", input: String? = nil,
                 focusCheck: (() -> String?)? = nil) -> String {
    let review = WindowPilotReview()
    let words: [String:(String,String)] = [
        "observe": ("Share this window?", "Share window"), "press": ("Press this control?", "Press once"),
        "type": ("Type this text?", "Type text"), "scroll": ("Scroll this window?", "Scroll window"),
        "key": ("Send this key?", "Send key"), "capture": ("Share an image of this window?", "Share screenshot"),
        "click": ("Click this spot?", "Click once"),
    ]
    guard let (title,button) = words[action] else { return "denied" }
    let name = String((target.app.localizedName ?? "App").prefix(100))
    let window = String(string(target.window, kAXTitleAttribute).prefix(120))
    let destination = [name, window, control?.label].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    let description = action == "observe"
        ? destination + "\nShare visible labels and control names with this agent for the request."
        : action == "key" && control != nil
            ? [input, control?.label, [name,window].filter { !$0.isEmpty }.joined(separator: " · ")]
                .compactMap { $0 }.joined(separator: "\n")
            : [destination,input].compactMap { $0 }.joined(separator: "\n\n")
    guard let screen = NSScreen.main else { return "review_unavailable" }
    let visible = screen.visibleFrame
    let height: CGFloat = action == "type" ? 280 : 148
    let frame = CGRect(x: visible.maxX - 388, y: visible.maxY - height - 16, width: 372, height: height)
    let panel = WindowPilotReviewPanel(contentRect: frame, styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.title = "Wolfpack · Mac window access"
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    let heading = NSTextField(labelWithString: title)
    heading.font = .boldSystemFont(ofSize: 16)
    let detail = NSTextField(wrappingLabelWithString: description)
    detail.maximumNumberOfLines = action == "type" ? 0 : 4
    let cancel = WindowPilotReviewButton(title: "Cancel", target: review, action: #selector(WindowPilotReview.deny))
    let accept = WindowPilotReviewButton(title: button, target: review, action: #selector(WindowPilotReview.allow))
    let buttons = NSStackView(views: [cancel, accept])
    let content = NSStackView(views: [heading, detail, buttons])
    content.orientation = .vertical
    content.alignment = .leading
    content.spacing = 8
    content.edgeInsets = NSEdgeInsets(top: 12, left: 16, bottom: 12, right: 16)
    detail.widthAnchor.constraint(lessThanOrEqualToConstant: 335).isActive = true
    panel.contentView = content

    if let refusal = focusCheck?() { return refusal }
    let highlight = control.flatMap { pilotHighlight($0.frame) }
    panel.orderFrontRegardless()
    defer { dismissPilotPanels([panel, highlight].compactMap { $0 }) }
    let deadline = ProcessInfo.processInfo.systemUptime + 30
    var focusRefusal: String?
    while review.accepted == nil && ProcessInfo.processInfo.systemUptime < deadline {
        guard target.stillFocused() else {
            return ["capture","click"].contains(action) ? target.imageTargetFailure() : "stale"
        }
        // A detected drift invalidates this review even if focus returns.
        if focusRefusal == nil { focusRefusal = focusCheck?() }
        // The helper is serving stdin, not running NSApplication.run().
        // Pump its own AppKit events so a physical click can reach the review.
        if let event = NSApp.nextEvent(matching: .any, until: Date(timeIntervalSinceNow: 0.04),
                                       inMode: .default, dequeue: true) {
            NSApp.sendEvent(event)
        }
    }
    guard let accepted = review.accepted else { return "review_expired" }
    return accepted ? (focusRefusal ?? focusCheck?() ?? "ok") : "cancelled"
}

func pilotHighlight(_ frame: CGRect, number: Int? = nil) -> NSPanel? {
    guard let primary = NSScreen.screens.first else { return nil }
    let f = frame.insetBy(dx: -3, dy: -3)
    let appKitFrame = CGRect(x: f.minX, y: primary.frame.maxY - f.maxY, width: f.width, height: f.height)
    let marker = NSPanel(contentRect: appKitFrame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    marker.ignoresMouseEvents = true
    marker.isOpaque = false
    marker.backgroundColor = .clear
    marker.hasShadow = false
    marker.level = .floating
    marker.contentView?.wantsLayer = true
    marker.contentView?.layer?.borderColor = NSColor.systemBlue.cgColor
    marker.contentView?.layer?.borderWidth = 3
    marker.contentView?.layer?.cornerRadius = 6
    if let number, let content = marker.contentView {
        let badge = NSTextField(labelWithString: String(number))
        badge.font = .boldSystemFont(ofSize: 13)
        badge.alignment = .center
        badge.textColor = .white
        badge.drawsBackground = true
        badge.backgroundColor = .systemBlue
        badge.frame = CGRect(x: 0, y: max(0, content.bounds.height - 21), width: 25, height: 21)
        content.addSubview(badge)
    }
    marker.orderFrontRegardless()
    return marker
}

func dismissPilotPanels(_ panels: [NSPanel]) {
    panels.forEach { $0.orderOut(nil) }
    // The stdin request loop can block before AppKit commits the window changes.
    CATransaction.flush()
}

func showPilotHighlights(_ markers: [NSPanel], on target: WindowPilotTarget, for duration: TimeInterval) -> String {
    defer { dismissPilotPanels(markers) }
    let deadline = ProcessInfo.processInfo.systemUptime + duration
    while target.stillFocused() {
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        if remaining <= 0 { return "ok" }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: min(remaining, 0.05)))
    }
    return "stale"
}

struct WindowPilotRequest: Decodable {
    let action: String
    let waitMs: Int?
    let observation: UUID?
    let label: String?
    let control: Int?
    let text: String?
    let key: String?
    let delta: Int32?
    let windowNumber: CGWindowID?
    let imageRef: UUID?
    let x: Int?
    let y: Int?
    let width: Int?
    let height: Int?
}

struct WindowControlInfo: Encodable {
    let number: Int
    let role: String
    let label: String
    let press: Bool
    let editor: Bool
}

func pilotScrollAreas(_ controls: [WindowPilotControl]) -> [WindowControlInfo] {
    controls.enumerated().compactMap { index, control in
        guard control.role == "AXScrollArea" else { return nil }
        return WindowControlInfo(number:index + 1,role:control.role,label:control.label,press:false,editor:false)
    }
}

struct WindowPilotResult: Encodable {
    let outcome: String
    var observation: UUID? = nil
    var target: UUID? = nil
    var application: String? = nil
    var window: String? = nil
    var buttons: [String]? = nil
    var controls: [WindowControlInfo]? = nil
    var focus: WindowFocusInfo? = nil
    var truncated: Bool? = nil
    var text: [String]? = nil
    var frame: CGRect? = nil
    var windowNumber: CGWindowID? = nil
    var imageRef: UUID? = nil
}

func windowPilot() -> Never {
    guard let bundle = ProcessInfo.processInfo.environment["WOLFPACK_WINDOW_PILOT_BUNDLE"],
          ["com.apple.calculator", "com.apple.TextEdit", "app.wolfpack.window-pilot-fixture", "frontmost"].contains(bundle) else {
        fail("Choose an app window before starting Mac window access.")
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.finishLaunching()
    var approved: WindowPilotTarget?
    let targetID = UUID()
    var snapshot: (id: UUID, expires: TimeInterval, buttons: [WindowPilotControl], complete: Bool, scrollCount: Int, bounds: CGRect, focus: WindowPilotFocus)?
    var imageApproval: (observation: UUID, window: CGWindowID, bounds: CGRect)?
    var imageView: (ref: UUID, window: CGWindowID, bounds: CGRect, width: Int, height: Int)?
    var pendingClick: (ref: UUID, window: CGWindowID, bounds: CGRect, point: CGPoint, hit: AXUIElement, role: String, label: String)?

    func waitForInitialWindow() -> WindowPilotTarget? {
        let deadline = ProcessInfo.processInfo.systemUptime + 12
        repeat {
            if let app = NSWorkspace.shared.frontmostApplication,
               windowAppEligible(app,requested:bundle),
               let target = WindowPilotTarget.focused(),
               target.app.processIdentifier == app.processIdentifier {
                return target
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.10))
        } while ProcessInfo.processInfo.systemUptime < deadline
        return nil
    }

    func handle(_ request: WindowPilotRequest) -> WindowPilotResult {
        if ["observe","wait_for","readback"].contains(request.action) {
            let waiting = request.action == "wait_for"
            if request.action != "observe" && approved == nil || waiting && request.label == nil {
                return WindowPilotResult(outcome: "stale")
            }
            snapshot = nil
            imageApproval = nil
            imageView = nil
            pendingClick = nil
            let active: WindowPilotTarget
            if let approved {
                guard let current = WindowPilotTarget.focused(), windowAppEligible(current.app,requested:bundle),
                      CFEqual(current.window,approved.window), current.app.processIdentifier == approved.app.processIdentifier,
                      approved.stillFocused() else { return WindowPilotResult(outcome: "stale") }
                active = current
            } else {
                guard let current = waitForInitialWindow() else { return WindowPilotResult(outcome: "target_not_ready") }
                let review = pilotReview(current, control: nil)
                guard review == "ok" else { return WindowPilotResult(outcome: review) }
                guard current.stillFocused() else { return WindowPilotResult(outcome: "stale") }
                approved = current
                active = current
            }
            if request.action == "readback" { RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15)) }
            guard active.stillFocused() else { return WindowPilotResult(outcome: "stale") }
            let waitSeconds = Double(min(10_000, max(1, request.waitMs ?? 4_000))) / 1_000
            let deadline = ProcessInfo.processInfo.systemUptime + waitSeconds
            var contents = pilotControls(active)
            var expectationExpired = false
            while waiting, let expected = request.label, !contents.text.contains(expected) &&
                contents.buttons.filter({ $0.label == expected }).count != 1 {
                guard active.stillFocused() else { return WindowPilotResult(outcome: "stale") }
                let remaining = deadline - ProcessInfo.processInfo.systemUptime
                if remaining <= 0 {
                    expectationExpired = true
                    break
                }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: min(0.18, remaining)))
                contents = pilotControls(active)
            }
            guard active.stillFocused() else { return WindowPilotResult(outcome: "stale") }
            let focus = active.keyboardFocus()
            guard active.stillFocused() else { return WindowPilotResult(outcome: "stale") }
            let id = UUID()
            snapshot = (id, ProcessInfo.processInfo.systemUptime + 60, contents.buttons, contents.complete, contents.scrollCount, active.bounds, focus)
            let controls = contents.buttons.enumerated().map { index, control in
                WindowControlInfo(number:index + 1,role:control.role,label:control.label,press:control.press,editor:control.editor)
            }
            return WindowPilotResult(outcome: expectationExpired ? "not_found" : "ok", observation: id, target: targetID,
                application: pilotText(active.app.localizedName ?? "App",limit:100),
                window: pilotText(string(active.window, kAXTitleAttribute),limit:120),
                buttons: contents.complete ? contents.buttons.filter(\.press).map(\.label) : [],
                controls: controls, focus: focus.info(contents.buttons), truncated: !contents.complete, text: contents.text)
        }
        let action = request.action
        if action == "validate_image" {
            guard let approved, let before = snapshot, ProcessInfo.processInfo.systemUptime < before.expires,
                  let view = imageView, view.ref == request.imageRef else { return WindowPilotResult(outcome:"stale") }
            guard CGPreflightScreenCaptureAccess() else { return WindowPilotResult(outcome:"screen_permission") }
            if let failure = approved.imageWindowFailure(view.window, bounds:view.bounds) {
                return WindowPilotResult(outcome:failure)
            }
            return WindowPilotResult(outcome:"ok")
        }
        if action == "dispatch_click" {
            let click = pendingClick
            pendingClick = nil
            guard let approved, let click, click.ref == request.imageRef else { return WindowPilotResult(outcome:"stale") }
            if let failure = approved.imageWindowFailure(click.window, bounds:click.bounds) {
                return WindowPilotResult(outcome:failure)
            }
            guard let current = approved.hit(click.point), CFEqual(current,click.hit),
                  string(current,kAXRoleAttribute) == click.role, pilotLabel(current,click.role) == click.label,
                  approved.stillFocused(),
                  let down = CGEvent(mouseEventSource:nil,mouseType:.leftMouseDown,mouseCursorPosition:click.point,mouseButton:.left),
                  let up = CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:click.point,mouseButton:.left) else {
                return WindowPilotResult(outcome:approved.imageTargetFailure())
            }
            for event in [down,up] {
                event.setIntegerValueField(.mouseEventClickState,value:1)
                event.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:Int64(click.window))
                event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:Int64(click.window))
                event.post(tap:.cghidEventTap)
            }
            return WindowPilotResult(outcome:"dispatched")
        }
        pendingClick = nil
        guard ["point", "show_controls", "capture", "check_capture", "press", "type", "key", "scroll", "click"].contains(action),
              let approved, let before = snapshot,
              before.id == request.observation, ProcessInfo.processInfo.systemUptime < before.expires else {
            return WindowPilotResult(outcome: "stale")
        }
        guard approved.stillFocused() else {
            return WindowPilotResult(outcome:["capture","check_capture","click"].contains(action) ? approved.imageTargetFailure() : "stale")
        }
        if action == "capture" {
            imageView = nil
            guard CGPreflightScreenCaptureAccess() else { return WindowPilotResult(outcome:"screen_permission") }
            guard let id = approved.captureID(), let bounds = rect(approved.window) else {
                return WindowPilotResult(outcome:approved.imageTargetFailure())
            }
            let review = pilotReview(approved,control:nil,action:action)
            guard review == "ok" else { return WindowPilotResult(outcome:review) }
            if let failure = approved.imageWindowFailure(id, bounds:bounds) { return WindowPilotResult(outcome:failure) }
            imageApproval = (before.id,id,bounds)
            return WindowPilotResult(outcome:"ok",frame:bounds,windowNumber:id)
        }
        if action == "check_capture" {
            let allowed = imageApproval
            imageApproval = nil
            guard let allowed, allowed.observation == before.id, allowed.window == request.windowNumber else {
                return WindowPilotResult(outcome:"stale")
            }
            if let failure = approved.imageWindowFailure(allowed.window, bounds:allowed.bounds) {
                return WindowPilotResult(outcome:failure)
            }
            guard let width = request.width, let height = request.height, (1...1500).contains(width), (1...1500).contains(height),
                  abs(Double(width)/allowed.bounds.width - Double(height)/allowed.bounds.height) < 0.04 else {
                return WindowPilotResult(outcome:"stale")
            }
            let ref = UUID()
            imageView = (ref,allowed.window,allowed.bounds,width,height)
            return WindowPilotResult(outcome:"ok",imageRef:ref)
        }
        if action == "click" {
            let view = imageView
            snapshot = nil
            imageView = nil
            guard let view, view.ref == request.imageRef else { return WindowPilotResult(outcome:"stale") }
            if let failure = approved.imageWindowFailure(view.window, bounds:view.bounds) {
                return WindowPilotResult(outcome:failure)
            }
            guard let x = request.x, let y = request.y, (0..<view.width).contains(x), (0..<view.height).contains(y) else {
                return WindowPilotResult(outcome:"stale")
            }
            let point = CGPoint(x:view.bounds.minX + (Double(x) + 0.5) * view.bounds.width / Double(view.width),
                                y:view.bounds.minY + (Double(y) + 0.5) * view.bounds.height / Double(view.height))
            guard let hit = approved.hit(point),
                  let marker = pilotHighlight(CGRect(x:point.x-9,y:point.y-9,width:18,height:18)) else {
                return WindowPilotResult(outcome:"stale")
            }
            let role = string(hit,kAXRoleAttribute)
            let label = pilotLabel(hit, role)
            let review = pilotReview(approved,control:nil,action:action,input:label.isEmpty ? "Highlighted point" : label)
            dismissPilotPanels([marker])
            guard review == "ok" else { return WindowPilotResult(outcome:review) }
            if let failure = approved.imageWindowFailure(view.window, bounds:view.bounds) {
                return WindowPilotResult(outcome:failure)
            }
            pendingClick = (view.ref,view.window,view.bounds,point,hit,role,label)
            return WindowPilotResult(outcome:"ok",windowNumber:view.window)
        }
        if action == "show_controls" {
            let candidates = before.buttons.enumerated().filter { approved.contains($0.element.node) && $0.element.unchanged() }
            guard approved.stillFocused() else { return WindowPilotResult(outcome:"stale") }
            var occupied: [CGRect] = []
            var markers: [NSPanel] = []
            for (index, control) in candidates where markers.count < 24 {
                guard !occupied.contains(where:{ $0.intersects(control.frame) }),
                      let mark = pilotHighlight(control.frame,number:index + 1) else { continue }
                markers.append(mark)
                occupied.append(control.frame)
            }
            guard !markers.isEmpty else { return WindowPilotResult(outcome:"not_found") }
            return WindowPilotResult(outcome:showPilotHighlights(markers, on:approved, for:1.75))
        }
        var target: WindowPilotControl?
        var automaticScroll = false
        let areas = before.buttons.filter { $0.role == "AXScrollArea" }
        // Re-scan before and after review: a new, removed or moved pane isn't
        // part of the observed choice, and a partial scan cannot prove uniqueness.
        func checkedScrollAreas() -> Bool {
            guard let active = WindowPilotTarget.focused(), CFEqual(active.window,approved.window),
                  active.app.processIdentifier == approved.app.processIdentifier, active.bounds == before.bounds else { return false }
            let latest = pilotControls(active)
            let current = latest.buttons.filter { $0.role == "AXScrollArea" }
            return latest.complete && latest.scrollCount == before.scrollCount &&
                current.count == areas.count && areas.allSatisfy { observed in
                    current.contains { CFEqual($0.node, observed.node) &&
                        $0.frame == observed.frame && $0.label == observed.label }
                } && approved.stillFocused()
        }
        func focusedScrollArea() -> WindowPilotControl? {
            var node = approved.focus()
            for _ in 0..<18 {
                guard let current = node, !CFEqual(current,approved.window), !windowProtected(current) else { return nil }
                if string(current,kAXRoleAttribute) == "AXScrollArea" {
                    return areas.first { CFEqual($0.node,current) }
                }
                node = chromeAXElement(attribute(current,kAXParentAttribute))
            }
            return nil
        }
        if ["point","press","type"].contains(action) || action == "scroll" && (request.control != nil || request.label != nil) {
            if let number = request.control, number > 0, before.buttons.indices.contains(number - 1) {
                target = before.buttons[number - 1]
            } else if let label = request.label {
                let matches = before.buttons.filter { $0.label == label }
                // An incomplete scan cannot establish that a name is unique.
                let latest = pilotControls(approved)
                if matches.count == 1, latest.complete, latest.buttons.filter({ $0.label == label }).count == 1 {
                    target = matches.first
                }
            }
            guard let target, approved.contains(target.node), target.unchanged() else {
                return WindowPilotResult(outcome: "stale")
            }
        } else if action == "scroll" {
            guard before.complete else {
                return WindowPilotResult(outcome:"scroll_target_required",controls:pilotScrollAreas(before.buttons))
            }
            guard checkedScrollAreas(), ProcessInfo.processInfo.systemUptime < before.expires else {
                return WindowPilotResult(outcome:"stale")
            }
            automaticScroll = true
            if before.scrollCount != 0 {
                target = before.scrollCount == 1 ? areas.first : focusedScrollArea()
                guard let target else {
                    return WindowPilotResult(outcome:"scroll_target_required",controls:pilotScrollAreas(before.buttons))
                }
                guard approved.contains(target.node), target.unchanged() else { return WindowPilotResult(outcome:"stale") }
            }
        }
        if action == "point", let control = target {
            guard approved.stillFocused() else { return WindowPilotResult(outcome:"stale") }
            guard let highlight = pilotHighlight(control.frame) else { return WindowPilotResult(outcome: "failed") }
            let outcome = showPilotHighlights([highlight], on:approved, for:0.65)
            return WindowPilotResult(outcome:outcome, frame:outcome == "ok" ? control.frame : nil)
        }
        // A wheel goes to the hit view, not to an AX object. Require the
        // closest scroll ancestor to be the selected pane (not a nested pane).
        func wheelHit(_ point: CGPoint, in pane: WindowPilotControl?) -> AXUIElement? {
            guard let hit = approved.hit(point) else { return nil }
            guard let pane else { return hit }
            var node: AXUIElement? = hit
            for _ in 0..<18 {
                guard let current = node, !windowProtected(current), !CFEqual(current,approved.window) else { return nil }
                if string(current,kAXRoleAttribute) == "AXScrollArea" {
                    return CFEqual(current,pane.node) ? hit : nil
                }
                node = chromeAXElement(attribute(current,kAXParentAttribute))
            }
            return nil
        }
        var wheel: (point: CGPoint, hit: AXUIElement, frame: CGRect?)?
        let input: String?
        switch action {
        case "press":
            guard let target, target.press else { return WindowPilotResult(outcome: "denied") }
            input = nil
        case "type":
            guard let target, target.editor, let value = request.text,
                  !value.isEmpty, value.utf16.count <= 360, !value.contains("\0") else { return WindowPilotResult(outcome: "denied") }
            input = value
        case "key":
            guard let key = request.key, windowKeyCodes[key] != nil else {
                return WindowPilotResult(outcome: "denied")
            }
            if case .control(let focused) = before.focus { target = focused }
            input = key
        case "scroll":
            guard target.map({ $0.role == "AXScrollArea" }) ?? true,
                  let delta = request.delta, delta != 0, (-1200...1200).contains(delta) else {
                return WindowPilotResult(outcome: "denied")
            }
            // Pin the point and its hit before review even if an AX scrollbar
            // is currently usable; its availability can change during review.
            let frame = target?.frame ?? before.bounds
            let point = CGPoint(x:frame.midX,y:frame.midY)
            if rect(approved.window) == before.bounds, before.bounds.contains(point),
               let hit = wheelHit(point,in:target) {
                wheel = (point,hit,rect(hit))
            }
            if target == nil && wheel == nil { return WindowPilotResult(outcome:"stale") }
            input = delta > 0 ? "Scroll down by \(delta)" : "Scroll up by \(-delta)"
        default: return WindowPilotResult(outcome: "denied")
        }
        snapshot = nil
        // Only a key inherits ambient focus. Explicit type reviews its named
        // editor and deliberately focuses that exact control after approval.
        func checkKeyboardFocus() -> String? {
            guard approved.stillFocused() else { return "stale" }
            return before.focus.refusal(current:approved.keyboardFocus())
        }
        let review = pilotReview(approved, control: target, action: action, input: input,
                                 focusCheck: action == "key" ? checkKeyboardFocus : nil)
        guard review == "ok" else { return WindowPilotResult(outcome: review) }
        guard approved.stillFocused(), (action == "key" || (target.map { $0.unchanged() && approved.contains($0.node) } ?? true)),
              approved.stillFocused() else { return WindowPilotResult(outcome: "stale") }
        if automaticScroll {
            guard checkedScrollAreas(),
                  before.scrollCount <= 1 || (target.map { selected in
                      focusedScrollArea().map { CFEqual($0.node,selected.node) } ?? false
                  } ?? false) else { return WindowPilotResult(outcome:"stale") }
        }
        let pid = approved.app.processIdentifier
        if action == "press", let target, pressable(target.node) {
            let pressed = AXUIElementPerformAction(target.node, kAXPressAction as CFString)
            return WindowPilotResult(outcome: pressed == .success ? "dispatched" : "unknown")
        }
        if action == "type", let target, let input {
            guard AXUIElementSetAttributeValue(target.node,kAXFocusedAttribute as CFString,kCFBooleanTrue) == .success,
                  let focused = approved.focus(), CFEqual(focused,target.node), approved.stillFocused() else {
                return WindowPilotResult(outcome: "stale")
            }
            var settable = DarwinBoolean(false)
            if AXUIElementIsAttributeSettable(focused,kAXSelectedTextAttribute as CFString,&settable) == .success && settable.boolValue {
                guard approved.stillFocused(), let current = approved.focus(), CFEqual(current,focused) else {
                    return WindowPilotResult(outcome:"focus_stale")
                }
                let changed = AXUIElementSetAttributeValue(focused,kAXSelectedTextAttribute as CFString,input as CFString)
                return WindowPilotResult(outcome: changed == .success ? "dispatched" : "unknown")
            }
            for character in input {
                guard approved.stillFocused(), let current = approved.focus(), CFEqual(current,focused),
                      let down = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:true),
                      let up = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:false) else {
                    return WindowPilotResult(outcome: "unknown")
                }
                let units = Array(String(character).utf16)
                down.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)
                down.postToPid(pid); up.postToPid(pid)
            }
            return WindowPilotResult(outcome: "dispatched")
        }
        if action == "key", let key = request.key, let code = windowKeyCodes[key],
           let down = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:true),
           let up = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:false) {
            let flags: CGEventFlags = key.hasPrefix("Shift+") ? .maskShift : key.hasPrefix("Command+") ? .maskCommand : []
            down.flags = flags; up.flags = flags
            if let refusal = checkKeyboardFocus() { return WindowPilotResult(outcome:refusal) }
            // Recheck the window after the AX queries, immediately before posting.
            guard approved.stillFocused() else { return WindowPilotResult(outcome:"stale") }
            down.postToPid(pid); up.postToPid(pid)
            return WindowPilotResult(outcome: "dispatched")
        }
        if action == "scroll", let delta = request.delta {
            if let target, let bar = chromeAXElement(attribute(target.node,kAXVerticalScrollBarAttribute)),
               approved.contains(bar), let current = attribute(bar,kAXValueAttribute) as? NSNumber {
                var settable = DarwinBoolean(false)
                if AXUIElementIsAttributeSettable(bar,kAXValueAttribute as CFString,&settable) == .success && settable.boolValue {
                    let minimum = (attribute(bar,kAXMinValueAttribute) as? NSNumber)?.doubleValue ?? 0
                    let maximum = (attribute(bar,kAXMaxValueAttribute) as? NSNumber)?.doubleValue ?? 1
                    let step = Double(delta) / max(200, 4 * target.frame.height)
                    let next = min(maximum,max(minimum,current.doubleValue + step * (maximum - minimum)))
                    guard target.unchanged(), approved.stillFocused() else { return WindowPilotResult(outcome:"stale") }
                    let changed = AXUIElementSetAttributeValue(bar,kAXValueAttribute as CFString,NSNumber(value: next))
                    return WindowPilotResult(outcome:changed == .success ? "dispatched" : "unknown")
                }
            }
            // WindowServer routes both pane and custom-surface wheels by
            // location. PID posting does not reliably reach the AppKit hit view.
            guard let wheel else { return WindowPilotResult(outcome:"stale") }
            guard CGPreflightPostEventAccess(),
                  let event = CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:-delta,wheel2:0,wheel3:0) else {
                return WindowPilotResult(outcome:"wheel_unavailable")
            }
            event.location = wheel.point
            guard target.map({ $0.unchanged() && approved.contains($0.node) }) ?? true,
                  let hit = wheelHit(wheel.point,in:target), CFEqual(hit,wheel.hit), rect(hit) == wheel.frame,
                  let active = WindowPilotTarget.focused(), active.app.processIdentifier == pid,
                  CFEqual(active.window,approved.window), active.bounds == before.bounds else {
                return WindowPilotResult(outcome:"stale")
            }
            event.post(tap:.cghidEventTap)
            // Posting is not a receiving receipt; the broker checks readback separately.
            return WindowPilotResult(outcome:"dispatched")
        }
        return WindowPilotResult(outcome: "stale")
    }

    while let line = readLine(), line.utf8.count <= 4_096 {
        let request = try? JSONDecoder().decode(WindowPilotRequest.self, from: Data(line.utf8))
        emit(request.map(handle) ?? WindowPilotResult(outcome: "failed"))
        FileHandle.standardOutput.write(Data([10]))
    }
    exit(0)
}

struct XNativeRequest: Decodable {
    let action: String
    let account: String
    let recipient: String?
    let tab: String?
    let conversation: String?
    let text: String?
}

struct XNativePage {
    let page: AXUIElement
    let path: String
    let tab: String
    let nodes: [AXUIElement]
}

struct XNativeReadback: Encodable {
    let outcome = "ok"
    let count: Int
    let empty: Bool?
    let authoredCount: Int
    let tab: String
    let conversation: String
}

func nativeXDirectMessage() -> Never {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    let handlePattern = "^[a-zA-Z0-9_]{1,15}$"
    guard let request = try? JSONDecoder().decode(XNativeRequest.self, from: data),
          request.account.range(of:handlePattern,options:.regularExpression) != nil,
          request.recipient?.range(of:handlePattern,options:.regularExpression) != nil || request.action == "observe",
          ["observe","open","stage","send","readback"].contains(request.action),
          let chrome = NSRunningApplication.runningApplications(withBundleIdentifier:"com.google.Chrome").first,
          !chrome.isHidden else { fail("Open your signed-in X Chat in Chrome.") }
    let sender = request.account.lowercased()
    let recipient = request.recipient?.lowercased() ?? ""
    let app = AXUIElementCreateApplication(chrome.processIdentifier)
    AXUIElementSetMessagingTimeout(app,0.5)
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system,0.5)
    AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)

    func role(_ node: AXUIElement) -> String { string(node,kAXRoleAttribute) }
    func labels(_ node: AXUIElement) -> [String] {
        [kAXTitleAttribute,kAXDescriptionAttribute,"AXPlaceholderValue"].map { string(node,$0) }
    }
    func xPath(_ node: AXUIElement) -> String? {
        let value = attribute(node,kAXURLAttribute)
        guard let url = value as? URL ?? (value as? String).flatMap({ URL(string:$0) }),
              url.scheme == "https", url.host == "x.com", url.port == nil,
              url.user == nil, url.password == nil else { return nil }
        return url.path
    }
    func digest(_ value: String) -> String {
        SHA256.hash(data:Data(value.utf8)).map { String(format:"%02x",$0) }.joined()
    }
    func scan(_ root: AXUIElement) -> [AXUIElement]? {
        let until = ProcessInfo.processInfo.systemUptime + 1.5
        var nodes: [AXUIElement] = [], pending = [root]
        while let node = pending.popLast() {
            if nodes.count >= 2200 || ProcessInfo.processInfo.systemUptime > until { return nil }
            nodes.append(node)
            if let children = attribute(node,kAXChildrenAttribute) as? [AXUIElement] {
                pending.append(contentsOf:children.reversed())
            }
        }
        return nodes
    }
    func foreground() -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == chrome.processIdentifier }
    func read() -> XNativePage? {
        guard let window = chromeAXElement(attribute(app,kAXFocusedWindowAttribute)),
              let identity = chromeSelectedTab(window),
              let page = findChromePage(window), let path = xPath(page),
              path == "/i/chat" || path.range(of:#"^/i/chat/[A-Za-z0-9_-]{1,160}/?$"#,options:.regularExpression) != nil,
              let nodes = scan(page) else { return nil }
        let profile = nodes.filter { role($0) == "AXLink" && labels($0).contains("Profile") && rect($0) != nil }
        let menus = nodes.filter { role($0) == "AXPopUpButton" && labels($0).contains("Account menu") && rect($0) != nil }
        guard profile.count == 1, xPath(profile[0])?.lowercased() == "/"+sender, menus.count == 1 else { return nil }
        let tab = digest("\(chrome.processIdentifier)\n\(CFHash(window))\n\(identity)")
        guard request.tab == nil || request.tab == tab else { return nil }
        return XNativePage(page:page,path:path,tab:tab,nodes:nodes)
    }
    func within(_ node: AXUIElement, labels expected: Set<String>) -> Bool {
        var current: AXUIElement? = node
        for _ in 0..<18 {
            guard let item = current else { return false }
            if labels(item).contains(where:expected.contains) { return true }
            current = chromeAXElement(attribute(item,kAXParentAttribute))
        }
        return false
    }
    func thread(_ page: XNativePage) -> (String, AXUIElement)? {
        let token = digest(page.tab+"\n"+page.path+"\n"+sender+"\n"+recipient)
        guard page.path != "/i/chat", request.conversation == nil || request.conversation == token else { return nil }
        let links = page.nodes.filter {
            role($0) == "AXLink" && xPath($0)?.lowercased() == "/"+recipient && rect($0) != nil &&
                !within($0,labels:["Messages","Conversations","Search"])
        }
        let editors = page.nodes.filter { role($0) == "AXTextArea" && rect($0) != nil }
        guard links.count == 1, editors.count == 1 else { return nil }
        return (token,editors[0])
    }
    func wait<T>(_ check: () -> T?) -> T? {
        let until = ProcessInfo.processInfo.systemUptime + 5.0
        repeat {
            if let result = check() { return result }
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.12))
        } while ProcessInfo.processInfo.systemUptime < until
        return nil
    }
    func pressKey(_ key: CGKeyCode, modifiers: CGEventFlags = []) {
        for down in [true,false] {
            let event = CGEvent(keyboardEventSource:nil,virtualKey:key,keyDown:down)
            event?.flags = modifiers
            event?.post(tap:.cghidEventTap)
        }
    }
    func clickVisible(_ node: AXUIElement, point: CGPoint) -> Bool {
        var hit: AXUIElement?
        guard foreground(),
              AXUIElementCopyElementAtPosition(system,Float(point.x),Float(point.y),&hit) == .success,
              let hit, chromeContains(hit,page:node), foreground(),
              let down = CGEvent(mouseEventSource:nil,mouseType:.leftMouseDown,mouseCursorPosition:point,mouseButton:.left),
              let up = CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:point,mouseButton:.left) else {
            return false
        }
        down.post(tap:.cghidEventTap)
        up.post(tap:.cghidEventTap)
        return true
    }
    func typeLiteral(_ text: String, while allowed: () -> Bool) -> Bool {
        for offset in stride(from:0,to:text.count,by:12) {
            guard foreground(), allowed() else { return false }
            let units = Array(text.dropFirst(offset).prefix(12).utf16)
            let event = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:true)
            event?.flags = []
            event?.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)
            event?.post(tap:.cghidEventTap)
            let release = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:false)
            release?.flags = []
            release?.post(tap:.cghidEventTap)
        }
        return true
    }
    func searchFocus(_ page: XNativePage) -> AXUIElement? {
        guard let item = chromeAXElement(attribute(app,kAXFocusedUIElementAttribute)),
              ["AXTextField","AXComboBox"].contains(role(item)), labels(item).contains("Search"),
              chromeContains(item,page:page.page) else { return nil }
        return item
    }
    func report(_ page: XNativePage) -> Never {
        var result: [String: String] = ["outcome":"ok","tab":page.tab]
        if let (token,_) = thread(page) { result["conversation"] = token }
        emit(result)
        exit(0)
    }
    guard let initial = read() else { fail("Select X Chat signed in as @"+sender+" in Chrome.") }
    if request.action == "observe" { report(initial) }
    if request.action == "open" {
        if thread(initial) != nil { report(initial) }
        guard initial.path == "/i/chat" else { fail("Select the X Chat inbox before searching for another recipient.","stale") }
        guard foreground() || chrome.activate(options: []) else { fail("Bring the X Chat inbox forward to search.") }
        guard let view = wait({ foreground() ? read() : nil }), view.tab == initial.tab, view.path == initial.path else {
            fail("Chrome switched tabs before search.","stale")
        }
        let currentFields = view.nodes.filter {
            ["AXTextField","AXComboBox"].contains(role($0)) && labels($0).contains("Search") && rect($0) != nil
        }
        guard currentFields.count == 1, let searchField = currentFields.first else {
            fail("X Chat's Search field changed while opening Chrome.","stale")
        }
        AXUIElementSetAttributeValue(searchField,kAXFocusedAttribute as CFString,kCFBooleanTrue)
        guard let focused = wait({ foreground() ? searchFocus(view) : nil }), CFEqual(focused,searchField) else {
            fail("Could not focus X Chat search.","stale")
        }
        let query = "@"+recipient
        if string(focused,kAXValueAttribute).lowercased() != query {
            pressKey(0,modifiers:.maskCommand)
            guard typeLiteral(query,while:{ searchFocus(view).map { CFEqual($0,focused) } == true }) else {
                fail("X Chat lost its Search field while entering the handle.","stale")
            }
        }
        let ready = wait { () -> Bool? in
            guard foreground(), let checked = read(), checked.tab == view.tab, checked.path == view.path,
                  let search = searchFocus(checked), string(search,kAXValueAttribute).lowercased() == query else { return nil }
            return true
        }
        guard ready == true, foreground() else { fail("X Chat did not accept the exact handle in Search.","stale") }
        pressKey(36)
        let location: (AXUIElement, CGPoint)? = wait {
            guard foreground(), let current = read(), current.tab == view.tab, current.path == view.path else { return nil }
            let results = current.nodes.filter {
                role($0) == "AXStaticText" && string($0,kAXValueAttribute).lowercased() == query && rect($0) != nil
            }
            guard results.count == 1, let box = rect(results[0]) else { return nil }
            return (results[0], CGPoint(x:box.midX,y:box.midY))
        }
        guard let (result, point) = location, foreground() else { fail("X Chat did not expose one result for @"+recipient+".","failed") }
        guard clickVisible(result,point:point) else { fail("The exact search result became covered or moved.","stale") }
        guard let opened = wait({ read().flatMap { $0.tab == view.tab && thread($0) != nil ? $0 : nil } }) else {
            fail("The opened X conversation did not verify @"+recipient+".","stale")
        }
        report(opened)
    }

    guard let text = request.text, !text.isEmpty, text.utf16.count <= 2000, !text.contains("\0"),
          !text.contains(where: \.isNewline), let (_,editor) = thread(initial) else {
        fail("Open the verified X conversation and supply a single-line message.","stale")
    }
    func messageReadback(_ page: XNativePage, empty: Bool?) -> XNativeReadback {
        let matches = page.nodes.filter {
            role($0) == "AXStaticText" && string($0,kAXValueAttribute) == text && within($0,labels:["Messages"])
        }
        // An identical incoming message is not evidence that Send worked.
        // If Chrome does not expose explicit authorship on a message container,
        // leave interrupted delivery unconfirmed rather than infer it from position.
        let authored = matches.filter { node in
            var parent = chromeAXElement(attribute(node,kAXParentAttribute))
            for _ in 0..<8 {
                guard let group = parent, !labels(group).contains("Messages"), role(group) != "AXWebArea" else { break }
                if ["AXGroup","AXRow","AXListItem"].contains(role(group)),
                   string(group,kAXDescriptionAttribute) == "Sent by you" { return true }
                parent = chromeAXElement(attribute(group,kAXParentAttribute))
            }
            return false
        }
        return XNativeReadback(count:matches.count,empty:empty,authoredCount:authored.count,
                               tab:page.tab,conversation:digest(page.tab+"\n"+page.path+"\n"+sender+"\n"+recipient))
    }
    if request.action == "readback" {
        emit(messageReadback(initial,empty:(attribute(editor,kAXValueAttribute) as? String)?.isEmpty))
        exit(0)
    }
    guard let draft = attribute(editor,kAXValueAttribute) as? String else {
        fail("X did not expose a readable draft field.","stale")
    }
    if request.action == "stage" {
        guard draft.isEmpty || draft == text else { fail("The X editor already contains a different draft.","conflict") }
        guard (foreground() || chrome.activate(options: [])),
              wait({ foreground() ? read().flatMap(thread) : nil }) != nil else {
            fail("The verified X conversation is no longer available.","stale")
        }
        if draft.isEmpty {
            AXUIElementSetAttributeValue(editor,kAXFocusedAttribute as CFString,kCFBooleanTrue)
            let focused = {
                chromeAXElement(attribute(app,kAXFocusedUIElementAttribute)).map { CFEqual($0,editor) } == true
            }
            guard wait({ focused() ? true : nil }) != nil, focused(),
                  (attribute(editor,kAXValueAttribute) as? String) == "", typeLiteral(text,while:focused) else {
                fail("X did not accept the exact draft in the verified conversation.","unknown")
            }
        }
        guard let view = wait({ read().flatMap { candidate in
            thread(candidate).flatMap { string($0.1,kAXValueAttribute) == text ? candidate : nil }
        } }) else { fail("X did not return the exact draft.","unknown") }
        emit(messageReadback(view,empty:nil))
        exit(0)
    }
    guard foreground(), draft == text else { fail("The X draft or focus changed before submission.","stale") }
    var parent = chromeAXElement(attribute(editor,kAXParentAttribute))
    var button: AXUIElement?
    for _ in 0..<6 {
        guard let group = parent, role(group) != "AXWebArea", let controls = scan(group) else { break }
        let sends = controls.filter {
            role($0) == "AXButton" && labels($0).contains(where:["Send","Send message"].contains) &&
                attribute($0,kAXEnabledAttribute) as? Bool == true && rect($0) != nil
        }
        if sends.count > 1 { fail("X showed more than one possible Send control.","stale") }
        if sends.count == 1 { button = sends[0]; break }
        parent = chromeAXElement(attribute(group,kAXParentAttribute))
    }
    guard let button, let current = read(), let (_,currentEditor) = thread(current),
          CFEqual(editor,currentEditor), string(currentEditor,kAXValueAttribute) == text,
          chromeContains(button,page:current.page), foreground() else {
        fail("X did not expose a unique Send control in the verified conversation.","stale")
    }
    if pressable(button) {
        guard AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else {
            fail("X did not confirm the Send action. Check the conversation before retrying.","unknown")
        }
    } else {
        guard let bounds = rect(button), clickVisible(button,point:CGPoint(x:bounds.midX,y:bounds.midY)) else {
            fail("X’s Send control became covered or moved.","stale")
        }
    }
    emit(["outcome":"ok"])
    exit(0)
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count <= 1 || (arguments.count == 2 && arguments.first == "x-chat") else { fail("Invalid desktop request.", "failed") }
if arguments == ["access"] || arguments == ["request-access"] {
    let allowed = arguments == ["request-access"]
        ? AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        : AXIsProcessTrusted()
    emit(["allowed": allowed, "screenRecording": CGPreflightScreenCaptureAccess()])
    exit(0)
}
guard AXIsProcessTrusted() else {
    fail("Allow Wolfpack under System Settings → Privacy & Security → Accessibility, then retry.")
}
if arguments == ["point"] { pickPoint() }
if arguments == ["chrome"] { chromeControl() }
if arguments == ["x-native-dm"] { nativeXDirectMessage() }
if arguments == ["window-pilot"] { windowPilot() }
if arguments.count == 2 { observeXChat(account: arguments[1]) }
struct ComposeRequest: Decodable {
    let action: String
    let ref: String
    let text: String
}
let compose: ComposeRequest? = arguments == ["compose"] ? {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    return try? JSONDecoder().decode(ComposeRequest.self, from: input)
}() : nil
if arguments == ["compose"] {
    guard let compose, ["fill","send"].contains(compose.action),
          !compose.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          compose.text.utf16.count <= 8000, !compose.text.contains("\0") else {
        fail("Supply one message of up to 8,000 characters.", "failed")
    }
}

let registeredPath = "/Applications/Grok Bot.app"
guard let target = NSRunningApplication.runningApplications(withBundleIdentifier: "com.anysphere.sand").first(where: {
    $0.bundleURL?.path == registeredPath && $0.bundleURL?.resolvingSymlinksInPath().path == registeredPath
}), !target.isHidden else {
    fail("Open Grok Bot from Applications and bring its window back, then retry.")
}

if !arguments.isEmpty && !target.isActive {
    guard target.activate(options: []) else {
        fail("Bring Grok Bot to the front to use this control.")
    }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.18))
}

let ax = AXUIElementCreateApplication(target.processIdentifier)
AXUIElementSetMessagingTimeout(ax, 0.6)
AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
func visibleWindow(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    let item = value as! AXUIElement
    return attribute(item, kAXMinimizedAttribute) as? Bool != true && rect(item) != nil ? item : nil
}

let immediateWindow = visibleWindow(attribute(ax, kAXFocusedWindowAttribute))
let windows = immediateWindow == nil
    ? (attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []).compactMap { visibleWindow($0) }
    : []
guard let window = immediateWindow ?? (windows.count == 1 ? windows.first : nil), let bounds = rect(window) else {
    fail("Open one Grok Bot window or select the window you want to use, then retry.")
}
let title = string(window, kAXTitleAttribute)
let controls: Set<String> = ["AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXTab", "AXSwitch"]
let readable: Set<String> = ["AXStaticText", "AXHeading", "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
let secure: Set<String> = ["AXSecureTextField", "AXPasswordField"]
struct Target {
    let node: AXUIElement
    let frame: CGRect
    let label: String
    let composer: Bool
}
var remaining = 0
var deadline: TimeInterval = 0
var elements: [Element] = []
var targets: [String: Target] = [:]
var omitted = false

var composers: [(node: AXUIElement, frame: CGRect, path: String)] = []
var heading: (depth: Int, y: CGFloat, label: String)?

func isComposer(_ element: AXUIElement) -> Bool {
    guard string(element, kAXRoleAttribute) == "AXTextArea",
          [string(element, kAXTitleAttribute), string(element, kAXDescriptionAttribute)].contains("Prompt") else {
        return false
    }
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success
        && settable.boolValue
}

func isSend(_ label: String) -> Bool {
    label == "Send message" || label == "Send"
}

func scan(_ element: AXUIElement, _ path: String, _ clip: CGRect) {
    guard remaining > 0, ProcessInfo.processInfo.systemUptime < deadline else {
        omitted = true
        return
    }
    remaining -= 1
    let role = string(element, kAXRoleAttribute)
    if secure.contains(role) || secure.contains(string(element, kAXSubroleAttribute)) { return }
    let frame = rect(element)
    let visible = frame.map { $0.intersects(clip) } ?? false
    if visible && (controls.contains(role) || readable.contains(role)) {
        let labels = [
            string(element, kAXTitleAttribute),
            string(element, kAXDescriptionAttribute),
            role == "AXStaticText" ? string(element, kAXValueAttribute) : "",
        ]
        let label = labels.filter { !$0.isEmpty }.reduce(into: [String]()) { parts, label in
            if !parts.contains(label) { parts.append(label) }
        }.joined(separator: " · ").trimmingCharacters(in: .whitespacesAndNewlines)
        if let frame, !label.isEmpty && role == "AXHeading", frame.minY >= bounds.minY,
           frame.minY <= bounds.minY + 160 {
            let depth = path.split(separator: ".").count
            // The chat header is above the transcript in the tree. Scrollback can overlap its frame.
            let current = heading ?? (depth: Int.max, y: CGFloat.greatestFiniteMagnitude, label: "")
            if depth < current.depth || depth == current.depth && frame.minY < current.y {
                heading = (depth, frame.minY, label)
            }
        }
        if let frame, role == "AXTextArea" && isComposer(element),
           clip.contains(CGPoint(x: frame.midX, y: frame.midY)) {
            composers.append((element, frame, path))
        } else if !label.isEmpty {
            var ref: String?
            if let frame, clip.contains(CGPoint(x: frame.midX, y: frame.midY)),
               controls.contains(role) && pressable(element) {
                let identity = [String(target.processIdentifier), title, String(describing: bounds),
                                path, role, string(element, kAXIdentifierAttribute), label,
                                String(describing: frame)].joined(separator: "\u{1f}")
                let hash = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
                targets[hash] = Target(node: element, frame: frame, label: label, composer: false)
                ref = hash
            }
            let item = Element(
                role: role, label: String(label.prefix(440)), ref: ref,
                selected: attribute(element, kAXSelectedAttribute) as? Bool,
                expanded: attribute(element, kAXExpandedAttribute) as? Bool,
                composer: nil
            )
            if elements.count < 150 {
                elements.append(item)
            } else {
                omitted = true
                // Keep the composer and available controls even in a long conversation.
                if ref != nil, let index = elements.lastIndex(where: { $0.ref == nil }) {
                    elements.remove(at: index)
                    elements.append(item)
                }
            }
        }
    }
    let childClip = role == "AXScrollArea" ? frame.map { clip.intersection($0) } ?? clip : clip
    if childClip.isNull { return }
    let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    for (index, child) in children.enumerated() {
        scan(child, path + "." + String(index), childClip)
        if remaining <= 0 || ProcessInfo.processInfo.systemUptime >= deadline { omitted = true; break }
    }
}
func refresh() {
    remaining = 3200
    deadline = ProcessInfo.processInfo.systemUptime + 3
    elements.removeAll(keepingCapacity: true)
    targets.removeAll(keepingCapacity: true)
    omitted = false
    composers.removeAll(keepingCapacity: true)
    heading = nil
    scan(window, "0", bounds)
    // The accessible placeholder disappears as soon as the composer has a value.
    for field in composers {
        let placeholder = string(field.node, "AXPlaceholderValue")
        let label = placeholder.hasPrefix("Message ") ? placeholder : heading.map { "Message " + $0.label } ?? ""
        guard label.hasPrefix("Message "), label.count > "Message ".count else { continue }
        let identity = [String(target.processIdentifier), title, field.path, label,
                        String(describing: field.frame)].joined(separator: "\u{1f}")
        let ref = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
        targets[ref] = Target(node: field.node, frame: field.frame, label: label, composer: true)
        elements.insert(Element(role: "AXTextArea", label: String(label.prefix(440)), ref: ref,
                                selected: nil, expanded: nil, composer: true), at: 0)
        if elements.count > 150 { elements.removeLast(); omitted = true }
    }
}

func draft(_ item: Target) -> String? {
    attribute(item.node, kAXValueAttribute) as? String
}

func emptyDraft(_ text: String) -> Bool {
    text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

func matchesDraft(_ expected: String, _ actual: String) -> Bool {
    actual == expected || actual == expected + "\n"
}

func waitForDraft(_ item: Target, matching: (String) -> Bool) -> Bool {
    let timeout = Date(timeIntervalSinceNow: 1.8)
    repeat {
        if let text = draft(item), matching(text) { return true }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.075))
    } while Date() < timeout
    return false
}

refresh()

if let compose {
    guard let field = targets[compose.ref], field.composer, isComposer(field.node),
          rect(field.node) == field.frame, let initial = draft(field) else {
        fail("The Grok Bot composer changed. Observe the intended conversation before trying again.", "stale")
    }
    guard emptyDraft(initial) || matchesDraft(compose.text, initial) else {
        fail("This Grok Bot conversation already has a different draft. The draft was left intact.", "conflict")
    }
    if !matchesDraft(compose.text, initial) {
        let written = AXUIElementSetAttributeValue(field.node, kAXValueAttribute as CFString, compose.text as CFString)
        guard written == .success, waitForDraft(field, matching: { matchesDraft(compose.text, $0) }) else {
            fail("Grok Bot did not confirm the draft text. Observe the composer before trying again.", "unknown")
        }
    }
    if compose.action == "fill" {
        emit(["outcome": "ok"])
        exit(0)
    }
    refresh()
    // Filling several lines can resize the composer. Match the conversation and exact text again.
    let fields = targets.values.filter { $0.composer && $0.label == field.label }
    let sends = targets.values.filter { !$0.composer && isSend($0.label) }
    guard let current = fields.first, fields.count == 1, let text = draft(current), matchesDraft(compose.text, text),
          let send = sends.first, sends.count == 1, pressable(send.node) else {
        fail("The message was drafted, but the matching Grok Bot Send button could not be verified.", "failed")
    }
    let status = AXUIElementPerformAction(send.node, kAXPressAction as CFString)
    guard status == .success, waitForDraft(current, matching: emptyDraft) else {
        fail("Grok Bot did not confirm submission. Inspect the conversation before retrying.", "unknown")
    }
    emit(["outcome": "ok"])
} else if let ref = arguments.first {
    guard let item = targets[ref], !item.composer, !isSend(item.label),
          rect(item.node) == item.frame, pressable(item.node) else {
        fail("The control changed or needs a specific desktop action. Observe Grok Bot again before acting.", "stale")
    }
    let status = AXUIElementPerformAction(item.node, kAXPressAction as CFString)
    guard status == .success else {
        fail("macOS did not confirm the action. Observe Grok Bot before attempting it again.", "unknown")
    }
    emit(["outcome": "ok"])
} else {
    guard !elements.isEmpty else { fail("Grok Bot did not expose visible controls or text. Bring its window to the front and retry.") }
    emit(Snapshot(window: String(title.prefix(200)), elements: elements, truncated: omitted))
}

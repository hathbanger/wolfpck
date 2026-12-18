import AppKit
import SwiftUI
import Darwin

@MainActor
final class VaultDelegate: NSObject, NSApplicationDelegate {
    let session: VaultSession
    var window: NSWindow?
    private var timer: Timer?, eventMonitor: Any?
    init(_ session: VaultSession) { self.session = session }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 590, height: 650),
                         styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window = w
        w.title = session.title
        w.minSize = NSSize(width: 420, height: 400)
        w.sharingType = .none
        w.isRestorable = false
        w.contentView = NSHostingView(rootView: VaultView(session: session))
        w.center()
        let menu = NSMenu()
        let edit = NSMenu(title: "Edit")
        for (title, action, shortcut) in [("Cut","cut:","x"), ("Copy","copy:","c"), ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: shortcut)
        }
        menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        NSApp.mainMenu = menu
        NSApp.activate(ignoringOtherApps: true)
        w.makeKeyAndOrderFront(nil)
        FileHandle.standardInput.readabilityHandler = { pipe in
            let request = pipe.availableData
            DispatchQueue.main.async {
                if request.isEmpty {
                    pipe.readabilityHandler = nil
                    NSApp.terminate(nil)
                } else {
                    NSApp.activate(ignoringOtherApps: true)
                    w.makeKeyAndOrderFront(nil)
                }
            }
        }
        eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .scrollWheel]) {
            self.session.activity()
            return $0
        }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
            MainActor.assumeIsolated { self.session.checkIdle() }
        }
        for notification in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(lock), name: notification, object: nil)
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(lock), name: NSNotification.Name("com.apple.screenIsLocked"), object: nil)
    }
    @objc func lock() { session.lock() }
    func applicationDidResignActive(_ notification: Notification) { if session.unlocked { lock() } }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
umask(0o077)
let args = CommandLine.arguments
guard args.count == 4, args[2] == "global" || UUID(uuidString: args[2]) != nil else { exit(2) }
MainActor.assumeIsolated {
    let model = VaultSession(directory: URL(fileURLWithPath: args[1], isDirectory: true), scope: args[2], title: args[3])
    let application = NSApplication.shared
    let delegate = VaultDelegate(model)
    application.setActivationPolicy(.accessory)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}

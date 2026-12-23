import Foundation

extension WidgetFeed.Summary {
    /// Shown in the widget gallery and while a widget first loads.
    public static var sample: Self {
        let now = Date().timeIntervalSince1970 * 1000
        func item(_ id: String, _ agent: String, _ color: String, _ title: String, _ minutes: Double) -> WidgetFeed.Item {
            .init(id: id, pack: "sample", packName: "Studio", agent: agent, thread: id, title: title, event: nil,
                  at: now - minutes * 60_000, queued: false, color: color, glasses: agent == "Juniper")
        }
        func chat(_ name: String, _ color: String, _ minutes: Double) -> WidgetFeed.Chat {
            .init(pack: "sample", packName: "Studio", thread: name, title: name, at: now - minutes * 60_000, group: false,
                  color: color, glasses: name == "Juniper")
        }
        return .init(
            at: now,
            needs: .init(count: 2, items: [item("a", "Juniper", "coral", "Which homepage should we ship?", 10),
                                           item("b", "Moss", "jade", "Approve the release notes", 180)]),
            work: .init(running: 2, queued: 0, items: [item("c", "Moss", "jade", "Tidying the onboarding flow", 4),
                                                       item("d", "Juniper", "coral", "Reviewing the new icons", 25)]),
            chats: [chat("Juniper", "coral", 3), chat("Moss", "jade", 40), chat("Wren", "blue", 180), chat("Ash", "violet", 300)],
            packs: [.init(id: "sample", name: "Studio", colorTheme: nil, thread: nil, paused: false, running: 2, queued: 1, needs: 2)])
    }
}

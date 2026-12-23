import SwiftUI
import WidgetKit
import WolfpackKit
import WolfpackUI

@main
struct WolfpackWidgets: WidgetBundle {
    var body: some Widget {
        NeedsYouWidget()
        WorkingNowWidget()
        QuickChatsWidget()
        PackStatusWidget()
    }
}

struct FeedEntry: TimelineEntry {
    let date: Date
    let state: WidgetFeed.State
    var pack: String?

    /// Re-dates one reading every five minutes, so "10 mins ago" stays true between refreshes.
    static func timeline(_ state: WidgetFeed.State, pack: String? = nil, from now: Date = .now) -> Timeline<FeedEntry> {
        let steps = state.summary == nil ? 1 : 24
        let entries = (0..<steps).map { FeedEntry(date: now.addingTimeInterval(Double($0) * 300), state: state, pack: pack) }
        return Timeline(entries: entries, policy: .after(now.addingTimeInterval(15 * 60)))
    }
}

struct FeedProvider: TimelineProvider {
    func placeholder(in context: Context) -> FeedEntry { .init(date: .now, state: .ready(.sample)) }

    func getSnapshot(in context: Context, completion: @escaping (FeedEntry) -> Void) {
        completion(.init(date: .now, state: context.isPreview ? .ready(.sample) : WidgetFeed.cached()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<FeedEntry>) -> Void) {
        Task { completion(FeedEntry.timeline(await WidgetFeed.load())) }
    }
}

struct NeedsYouWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "needs-you", provider: FeedProvider()) { NeedsYouView(entry: $0) }
            .configurationDisplayName("Needs you")
            .description("Questions and decisions waiting for your answer.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct WorkingNowWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "working-now", provider: FeedProvider()) { WorkingNowView(entry: $0) }
            .configurationDisplayName("Working now")
            .description("What your wolves are working on.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct QuickChatsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "quick-chats", provider: FeedProvider()) { QuickChatsView(entry: $0) }
            .configurationDisplayName("Quick chats")
            .description("Jump into your latest conversations.")
            .supportedFamilies([.systemMedium])
    }
}

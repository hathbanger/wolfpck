import AppIntents
import SwiftUI
import WidgetKit
import WolfpackKit
import WolfpackUI

struct PackChoice: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Pack"
    static let defaultQuery = PackQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { .init(title: "\(name)") }
}

struct PackQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [PackChoice] { choices().filter { identifiers.contains($0.id) } }
    func suggestedEntities() async throws -> [PackChoice] {
        if case .ready(let summary) = await WidgetFeed.load() { return summary.packs.map { .init(id: $0.id, name: $0.name) } }
        return []
    }

    private func choices() -> [PackChoice] {
        (WidgetFeed.cached().summary?.packs ?? []).map { .init(id: $0.id, name: $0.name) }
    }
}

struct ChoosePack: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Choose a Pack"
    @Parameter(title: "Pack") var pack: PackChoice?
}

struct PackProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> FeedEntry { .init(date: .now, state: .ready(.sample)) }

    func snapshot(for intent: ChoosePack, in context: Context) async -> FeedEntry {
        .init(date: .now, state: context.isPreview ? .ready(.sample) : WidgetFeed.cached(), pack: intent.pack?.id)
    }

    func timeline(for intent: ChoosePack, in context: Context) async -> Timeline<FeedEntry> {
        FeedEntry.timeline(await WidgetFeed.load(), pack: intent.pack?.id)
    }
}

struct PackStatusWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "pack-status", intent: ChoosePack.self, provider: PackProvider()) { PackStatusView(entry: $0) }
            .configurationDisplayName("Pack status")
            .description("One Pack at a glance. Tap to chat with its Alpha.")
            .supportedFamilies([.systemSmall])
    }
}

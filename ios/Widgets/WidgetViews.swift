import SwiftUI
import WidgetKit
import WolfpackKit
import WolfpackUI

extension WidgetFeed.State {
    var summary: WidgetFeed.Summary? { if case .ready(let summary) = self { summary } else { nil } }
}

/// Shared frame: the canvas, the signed-out and offline states, and an age once the reading is old.
struct WidgetFrame<Content: View>: View {
    let entry: FeedEntry
    let title: String
    let link: URL
    @ViewBuilder let content: (WidgetFeed.Summary, WolfpackPalette) -> Content
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let palette = WolfpackPalette.resolve("system", scheme: scheme)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(title).font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.quiet).lineLimit(1)
                Spacer(minLength: 0)
                if let summary = entry.state.summary, entry.date.timeIntervalSince(summary.date) > 45 * 60 {
                    Text(WolfpackDate.label(summary.date, relativeTo: entry.date))
                        .font(WolfpackType.font(11, relativeTo: .caption2)).foregroundStyle(palette.quiet).lineLimit(1)
                        .accessibilityLabel("Updated " + WolfpackDate.label(summary.date, inSentence: true, relativeTo: entry.date))
                }
            }
            switch entry.state {
            case .ready(let summary): content(summary, palette)
            case .signedOut: message("Open Wolfpack to turn this on.", palette)
            case .unavailable: message("Can’t reach Wolfpack. It’ll try again soon.", palette)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(palette.ink)
        .containerBackground(palette.canvas, for: .widget)
        .widgetURL(link)
    }

    private func message(_ text: String, _ palette: WolfpackPalette) -> some View {
        Text(text).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// Tinted Home Screens flatten a face to one shape, so those show an initial instead.
struct WidgetFace: View {
    let name: String
    let color: String?
    let glasses: Bool
    var group = false
    let size: CGFloat
    let palette: WolfpackPalette
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        Group {
            if group {
                Image(systemName: "person.2.fill").font(.system(size: size * 0.4))
                    .foregroundStyle(palette.quiet)
                    .frame(width: size, height: size)
                    .background(palette.surface, in: Circle())
            } else if mode == .fullColor {
                WolfpackFace(color: color ?? "coral", glasses: glasses).frame(width: size, height: size)
            } else {
                Text(name.prefix(1).uppercased()).font(.system(size: size * 0.45, weight: .semibold))
                    .frame(width: size, height: size)
                    .overlay(Circle().strokeBorder(lineWidth: 1.5))
            }
        }
        .accessibilityHidden(true)
    }
}

private struct ItemRow: View {
    let item: WidgetFeed.Item
    let now: Date
    let palette: WolfpackPalette

    private var detail: String {
        let when = item.queued == true ? "Queued" : item.date.map { WolfpackDate.label($0, .compact, relativeTo: now) }
        return [item.agent, when].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Link(destination: item.link) {
            HStack(spacing: 9) {
                WidgetFace(name: item.agent, color: item.color, glasses: item.glasses, size: 28, palette: palette)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title).font(WolfpackType.font(14, relativeTo: .subheadline, weight: .medium))
                        .foregroundStyle(palette.ink).lineLimit(1).privacySensitive()
                    Text(detail).font(WolfpackType.font(12, relativeTo: .caption)).foregroundStyle(palette.quiet).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ItemList: View {
    let items: [WidgetFeed.Item]
    let total: Int
    let now: Date
    let palette: WolfpackPalette
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let shown = items.prefix(family == .systemLarge ? 6 : 2)
        VStack(alignment: .leading, spacing: family == .systemLarge ? 12 : 9) {
            ForEach(shown) { ItemRow(item: $0, now: now, palette: palette) }
            if total > shown.count {
                Text("+\(total - shown.count) more").font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                    .foregroundStyle(palette.quiet)
            }
        }
    }
}

private struct BigCount: View {
    let count: Int
    let caption: String
    let highlighted: Bool
    let palette: WolfpackPalette

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(count.formatted()).font(WolfpackType.font(46, relativeTo: .largeTitle, weight: .semibold))
                .monospacedDigit().foregroundStyle(highlighted ? palette.accent : palette.ink)
                .minimumScaleFactor(0.6).lineLimit(1).contentTransition(.numericText()).widgetAccentable()
            Text(caption).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet)
                .lineLimit(2).privacySensitive()
        }
        .frame(maxHeight: .infinity, alignment: .bottomLeading)
        .accessibilityElement(children: .combine)
    }
}

private struct Quiet: View {
    let text: String
    let palette: WolfpackPalette

    var body: some View {
        Text(text).font(WolfpackType.font(15, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct NeedsYouView: View {
    let entry: FeedEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let needs = entry.state.summary?.needs
        let only = family == .systemSmall && needs?.count == 1 ? needs?.items.first?.link : nil
        WidgetFrame(entry: entry, title: "Needs you", link: only ?? WidgetLink.activity.url) { summary, palette in
            if family == .systemSmall {
                BigCount(count: summary.needs.count,
                         caption: summary.needs.items.first.map { $0.agent + ": " + $0.title } ?? "All clear",
                         highlighted: summary.needs.count > 0, palette: palette)
            } else if summary.needs.count == 0 {
                Quiet(text: "All clear. Nobody’s waiting on you.", palette: palette)
            } else {
                ItemList(items: summary.needs.items, total: summary.needs.count, now: entry.date, palette: palette)
            }
        }
    }
}

struct WorkingNowView: View {
    let entry: FeedEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        WidgetFrame(entry: entry, title: "Working now", link: WidgetLink.activity.url) { summary, palette in
            let total = summary.work.running + summary.work.queued
            if family == .systemSmall {
                BigCount(count: summary.work.running,
                         caption: summary.work.queued > 0 ? "\(summary.work.queued) queued"
                             : summary.work.running == 0 ? "The pack is resting" : summary.work.running == 1 ? "wolf at work" : "wolves at work",
                         highlighted: summary.work.running > 0, palette: palette)
            } else if total == 0 {
                Quiet(text: "The pack is resting.", palette: palette)
            } else {
                ItemList(items: summary.work.items, total: total, now: entry.date, palette: palette)
            }
        }
    }
}

struct QuickChatsView: View {
    let entry: FeedEntry

    var body: some View {
        WidgetFrame(entry: entry, title: "Quick chats", link: WidgetLink.activity.url) { summary, palette in
            if summary.chats.isEmpty {
                Quiet(text: "Your latest chats will show up here.", palette: palette)
            } else {
                HStack(alignment: .top, spacing: 8) {
                    ForEach(summary.chats.prefix(4)) { chat in
                        Link(destination: chat.link) {
                            VStack(spacing: 4) {
                                WidgetFace(name: chat.title, color: chat.color, glasses: chat.glasses, group: chat.group,
                                           size: 46, palette: palette)
                                Text(chat.title).font(WolfpackType.font(13, relativeTo: .footnote, weight: .medium))
                                    .foregroundStyle(palette.ink).lineLimit(1)
                                Text(WolfpackDate.label(chat.date, .compact, relativeTo: entry.date))
                                    .font(WolfpackType.font(11, relativeTo: .caption2)).foregroundStyle(palette.quiet)
                                    .lineLimit(1).minimumScaleFactor(0.8)
                            }
                            .frame(maxWidth: .infinity)
                            .contentShape(Rectangle())
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .frame(maxHeight: .infinity)
            }
        }
    }
}

struct PackStatusView: View {
    let entry: FeedEntry

    var body: some View {
        let packs = entry.state.summary?.packs ?? []
        let pack = entry.pack.map { id in packs.first { $0.id == id } } ?? packs.first
        WidgetFrame(entry: entry, title: pack?.name ?? "Pack", link: pack?.link ?? WidgetLink.activity.url) { _, palette in
            if let pack {
                VStack(alignment: .leading, spacing: 7) {
                    row(pack.needs, pack.needs == 1 ? "needs you" : "need you", highlighted: pack.needs > 0, pack, palette)
                    row(pack.running, "working", highlighted: false, pack, palette)
                    if pack.paused {
                        Label("Paused", systemImage: "pause.fill")
                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .medium)).foregroundStyle(palette.quiet)
                    } else {
                        row(pack.queued, "queued", highlighted: false, pack, palette)
                    }
                }
                .frame(maxHeight: .infinity, alignment: .bottomLeading)
            } else {
                Quiet(text: entry.pack == nil ? "Create a Pack to see it here." : "This Pack is gone. Hold to pick another.", palette: palette)
            }
        }
    }

    private func row(_ count: Int, _ label: String, highlighted: Bool, _ pack: WidgetFeed.Pack, _ palette: WolfpackPalette) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(count.formatted()).font(WolfpackType.font(22, relativeTo: .title2, weight: .semibold)).monospacedDigit()
                .foregroundStyle(highlighted ? palette.packAccent(pack.colorTheme) : palette.ink).widgetAccentable(highlighted)
            Text(label).font(WolfpackType.font(13, relativeTo: .footnote)).foregroundStyle(palette.quiet).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

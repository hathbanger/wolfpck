import SwiftUI
import WolfpackKit
import WolfpackUI

struct CouncilDocketView: View {
    let hearings: [PackCouncils.Hearing]
    let seats: [PackCouncils.Seat]
    let style: CouncilStyle
    let memberToAsk: ((PackCouncils.Point) -> PackCouncils.Seat?)?
    let ask: (PackCouncils.Point) -> Void

    @State private var hearingID: String?
    @State private var filter: PackCouncils.Point.Status?
    @State private var expanded: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var hearing: PackCouncils.Hearing? {
        hearings.first { $0.id == hearingID } ?? hearings.last(where: \.isOpen) ?? hearings.last
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let hearing {
                if hearings.count > 1 { hearingPicker }
                VStack(alignment: .leading, spacing: 5) {
                    style.heading(hearing.name + " hearing")
                    style.caption(hearing.isOpen
                        ? (hearing.isClosing ? "Waiting for final rulings" : hearing.status.isEmpty ? "Hearing open" : hearing.status)
                        : "Hearing ended")
                }
                if !hearing.points.isEmpty {
                    filters(hearing.points)
                    if filter == .unproven {
                        style.caption("The member recorded that the evidence left this point open.")
                    }
                    LazyVStack(spacing: 7) {
                        ForEach(hearing.points.filter { filter == nil || $0.status == filter }) { point in
                            docketRow(point)
                        }
                    }
                } else {
                    style.caption("No points on this docket yet.")
                }
            } else {
                style.heading("No hearing for this review")
                style.caption("Guest answers and rulings appear here when a hearing opens.")
            }
        }
    }

    private var hearingPicker: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 7) {
                ForEach(hearings.reversed()) { item in
                    filterButton(item.name, selected: hearing?.id == item.id) {
                        hearingID = item.id
                        filter = nil
                        expanded = nil
                    }
                    .accessibilityIdentifier("council-hearing-" + item.id)
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private func filters(_ points: [PackCouncils.Point]) -> some View {
        let counts = Dictionary(grouping: points, by: \.status).mapValues(\.count)
        return ScrollView(.horizontal) {
            HStack(spacing: 6) {
                filterButton("All \(points.count)", selected: filter == nil) { filter = nil }
                ForEach(PackCouncils.Point.Status.allCases, id: \.self) { status in
                    if let count = counts[status], count > 0 {
                        filterButton(status.rawValue + " \(count)", selected: filter == status) {
                            filter = filter == status ? nil : status
                        }
                        .accessibilityIdentifier("council-docket-filter-" + status.rawValue.lowercased())
                    }
                }
            }
        }
        .scrollIndicators(.hidden)
        .onChange(of: counts) { _, current in
            if let filter, current[filter] == nil { self.filter = nil }
        }
    }

    private func filterButton(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .background(selected ? style.palette.surface : .clear, in: Capsule())
            .overlay { if selected { Capsule().strokeBorder(style.palette.line) } }
            .foregroundStyle(selected ? style.palette.ink : style.palette.quiet)
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func docketRow(_ point: PackCouncils.Point) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
                    expanded = expanded == point.id ? nil : point.id
                }
            } label: {
                HStack(alignment: .top, spacing: 9) {
                    Text(point.number.formatted())
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .monospacedDigit()
                        .frame(width: 29, height: 29)
                        .background(style.palette.canvas, in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 5) {
                        style.caption(point.kind + " · " + (seats.first { $0.id == point.owner }?.name ?? "Council"))
                        Text(point.title)
                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            .lineLimit(expanded == point.id ? nil : 2)
                        Text(point.status.rawValue)
                            .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                            .foregroundStyle(point.status == .unproven || point.status == .answered ? style.palette.accent : style.palette.quiet)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: expanded == point.id ? "chevron.up" : "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(style.palette.quiet)
                        .accessibilityHidden(true)
                }
                .padding(11)
                .multilineTextAlignment(.leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(point.title)
            .accessibilityValue(point.status.rawValue + (expanded == point.id ? ", expanded" : ", collapsed"))
            .accessibilityIdentifier("council-point-" + point.id)
            if expanded == point.id {
                VStack(alignment: .leading, spacing: 9) {
                    if let detail = point.detail, detail != point.title { record("Question", text: detail) }
                    if let answer = point.answer { record("Guest answer", text: answer) }
                    else { style.caption("No guest answer recorded") }
                    if let reason = point.reason { record("Ruling reason", text: reason) }
                    if let member = memberToAsk?(point) {
                        style.action("Ask " + member.name, symbol: "text.bubble") { ask(point) }
                            .accessibilityIdentifier("council-ask-point-" + point.id)
                    }
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(style.palette.canvas, in: RoundedRectangle(cornerRadius: 10))
                .padding([.horizontal, .bottom], 9)
            }
        }
        .councilSurface(style.palette)
    }

    private func record(_ title: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            style.heading(title, size: 14)
            Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                 ?? AttributedString(text))
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .textSelection(.enabled)
        }
    }
}

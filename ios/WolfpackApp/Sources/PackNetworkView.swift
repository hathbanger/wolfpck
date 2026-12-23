import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackNetworkView: View {
    private enum Filter: String, CaseIterable {
        case all = "All"
        case pending = "Pending"
    }

    let pack: String
    let client: WolfpackClient
    let members: [WolfpackMember]
    let palette: WolfpackPalette
    let signedOut: () async -> Void

    @State private var view: PackNetworkSnapshot?
    @State private var unavailable = false
    @State private var attempt = 0
    @State private var filter: Filter = .all
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if unavailable {
                    HStack(spacing: 8) {
                        Label(view == nil ? "Couldn’t load the network" : "Network updates delayed", systemImage: "arrow.clockwise")
                            .foregroundStyle(palette.quiet)
                        Spacer(minLength: 0)
                        Button("Retry") { attempt += 1 }
                            .buttonStyle(.plain)
                            .foregroundStyle(palette.accent)
                            .frame(minHeight: 44)
                    }
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                }
                if let view {
                    let deliveries = filter == .all ? view.traffic : view.traffic.filter { PackNetworkSnapshot.pendingStates.contains($0.state) }
                    HStack(spacing: 8) {
                        counter("Delivered", count: view.delivered)
                        counter("Pending", count: view.pending)
                    }
                    if !view.traffic.isEmpty {
                        filters
                    }
                    if deliveries.isEmpty {
                        Text(filter == .all ? "No deliveries yet" : "No pending deliveries in recent activity.")
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .foregroundStyle(palette.quiet)
                            .padding(.vertical, 8)
                    } else {
                        let membersByID = Dictionary(members.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                        LazyVStack(spacing: 0) {
                            ForEach(deliveries) { item in
                                if item.id != deliveries.first?.id {
                                    Rectangle().fill(palette.line).frame(height: 1)
                                }
                                delivery(item, members: membersByID)
                            }
                        }
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
                    }
                } else if !unavailable {
                    WolfpackLoadingLine("Opening network", palette: palette)
                }
            }
            .padding(16)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .task(id: Refresh(pack: pack, attempt: attempt, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            await watch()
        }
    }

    private struct Refresh: Equatable {
        let pack: String
        let attempt: Int
        let active: Bool
    }

    private func watch() async {
        while !Task.isCancelled {
            do {
                let snapshot = try await client.packNetwork(pack: pack)
                guard !Task.isCancelled else { return }
                view = snapshot
                unavailable = false
            } catch WolfpackError.signedOut {
                if !Task.isCancelled { await signedOut() }
                return
            } catch {
                guard !Task.isCancelled else { return }
                unavailable = true
            }
            let interval = unavailable ? 8 : view?.pending == 0 ? 6 : 3
            do { try await Task.sleep(for: .seconds(interval)) } catch { return }
        }
    }

    private func counter(_ title: String, count: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(count, format: .number)
                .font(WolfpackType.font(24, relativeTo: .title2, weight: .semibold))
                .monospacedDigit()
                .contentTransition(.numericText())
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: count)
            Text(title)
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(count.formatted())
        .accessibilityIdentifier("network-" + title.lowercased())
    }

    private var filters: some View {
        HStack(spacing: 8) {
            ForEach(Filter.allCases, id: \.self) { item in
                Button(item.rawValue) { filter = item }
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .foregroundStyle(filter == item ? palette.ink : palette.quiet)
                    .background(filter == item ? palette.surface : .clear, in: Capsule())
                    .overlay { if filter == item { Capsule().strokeBorder(palette.line) } }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(filter == item ? .isSelected : [])
                    .accessibilityIdentifier("network-filter-" + item.rawValue.lowercased())
            }
        }
    }

    private func delivery(_ item: PackNetworkSnapshot.Delivery, members: [String: WolfpackMember]) -> some View {
        let sender = item.sender ?? "Former agent"
        let recipient = item.recipient ?? "Former agent"
        let description = item.label + " · " + item.status
        return VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center, spacing: 7) {
                endpoint(sender, member: item.senderId.flatMap { members[$0] })
                deliveryTrack(moving: item.isMoving && !unavailable)
                    .frame(width: 38, height: 12)
                    .accessibilityHidden(true)
                endpoint(recipient, member: item.recipientId.flatMap { members[$0] })
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(description)
                    .foregroundStyle(item.isMoving && !unavailable ? palette.accent : palette.quiet)
                if item.tries > 1 { Text("· \(item.tries) attempts") }
                Spacer(minLength: 0)
                if let date = item.date { Text(WolfpackDate.label(date, .message)).monospacedDigit() }
            }
            .font(WolfpackType.font(12, relativeTo: .caption))
            .foregroundStyle(palette.quiet)
        }
        .padding(12)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(sender + " to " + recipient)
        .accessibilityValue(description)
        .accessibilityIdentifier("network-delivery-" + item.id)
    }

    private func endpoint(_ name: String, member: WolfpackMember?) -> some View {
        HStack(spacing: 5) {
            if let member {
                WolfpackFace(color: member.color, glasses: member.glasses)
                    .frame(width: 22, height: 22)
            }
            Text(name)
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func deliveryTrack(moving: Bool) -> some View {
        HStack(spacing: 4) {
            ZStack(alignment: .leading) {
                Capsule().fill(palette.line).frame(height: 2)
                if moving && scenePhase == .active && !reduceMotion {
                    TimelineView(.animation(minimumInterval: 1 / 24)) { timeline in
                        let progress = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.15) / 1.15
                        Circle().fill(palette.accent)
                            .frame(width: 5, height: 5)
                            .offset(x: CGFloat(progress) * 20)
                    }
                } else if moving {
                    Circle().fill(palette.accent).frame(width: 5, height: 5)
                }
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 8, weight: .semibold))
                .foregroundStyle(palette.quiet)
        }
    }
}

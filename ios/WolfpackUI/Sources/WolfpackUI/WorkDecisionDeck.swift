import SwiftUI
import WolfpackKit

private extension MobileWork.Decision {
    var version: AssignmentVersion {
        .init(id: "work/" + pack + "/" + id + "/" + task, attempt: stop, workshop: handoff,
              input: approval ?? question?.id, revision: question?.version ?? epoch, status: nil, failed: false)
    }
    var left: DeckAction? {
        if approval != nil { return .deny }
        return stop != nil || canStopQuestion == true ? .cancel : nil
    }
}

extension AssignmentOutbox {
    public func visibleDecisions(_ cards: [MobileWork.Decision]) -> [MobileWork.Decision] {
        cards.filter { visible($0.version) }
    }
}

public struct WorkDecisionDeck: View {
    private let cards: [MobileWork.Decision]
    private let moving: Int
    private let client: WolfpackClient
    private let palette: WolfpackPalette
    private let outbox: AssignmentOutbox
    private let open: (MobileWork.Decision) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selected: String?

    public init(cards: [MobileWork.Decision], moving: Int, client: WolfpackClient, palette: WolfpackPalette,
                outbox: AssignmentOutbox, open: @escaping (MobileWork.Decision) -> Void) {
        self.cards = cards
        self.moving = moving
        self.client = client
        self.palette = palette
        self.outbox = outbox
        self.open = open
    }

    public var body: some View {
        let visible = outbox.visibleDecisions(cards)
        VStack(alignment: .leading, spacing: 8) {
            if let position = AssignmentDeckPosition(visible.map { $0.version.id }, selected: selected) {
                HStack {
                    WorkSectionHeading("Needs you", systemImage: "hand.raised", palette: palette)
                    Spacer()
                    Text("\(position.index + 1) of \(position.count)").foregroundStyle(palette.quiet).font(.subheadline)
                    if position.count > 1 {
                        step("Previous", id: position.previous, icon: "chevron.left")
                        step("Next", id: position.next, icon: "chevron.right")
                    }
                }
                .contentShape(Rectangle())
                .simultaneousGesture(DragGesture(minimumDistance: 24).onEnded { value in
                    let dx = value.translation.width
                    guard abs(dx) > abs(value.translation.height),
                          let next = dx < 0 ? position.next : position.previous else { return }
                    choose(next)
                })
                let card = visible[position.index]
                decision(card, position: position).id(card.version)
            } else {
                Label(moving == 0 ? "You’re caught up." : "You’re caught up. \(moving) \(moving == 1 ? "thing is" : "things are") moving.",
                      systemImage: "checkmark.circle").foregroundStyle(palette.quiet)
            }
        }
        .onChange(of: cards.map(\.version)) { old, new in outbox.retire(old, keeping: new) }
    }

    private func decision(_ card: MobileWork.Decision, position: AssignmentDeckPosition) -> some View {
        let failure = outbox.failure(card.version)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(card.agent + " · " + card.packName)
                    .font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).lineLimit(1)
                Spacer()
                Menu {
                    if card.handoff != nil { Button("Hand off to Workshop") { submit(.workshop, card: card) } }
                    if let left = card.left { Button(left.title) { submit(left, card: card) } }
                    Button("Open chat") { open(card) }
                } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44) }
                .accessibilityLabel("Assignment actions")
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(card.title).font(WolfpackType.font(20, relativeTo: .title3, weight: .semibold)).lineLimit(2)
                Text(failure.map { "Action failed. " + $0.message } ?? card.detail)
                    .font(.subheadline).foregroundStyle(failure == nil ? palette.quiet : palette.ink).lineLimit(2)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            .onTapGesture(count: 2) { open(card) }
            HStack {
                if card.at > 0 {
                    Label(Date(timeIntervalSince1970: card.at / 1000).formatted(date: .abbreviated, time: .omitted),
                          systemImage: "calendar").font(.caption).foregroundStyle(palette.quiet)
                }
                Spacer(minLength: 0)
                if let failure { Button(failure.action.retryTitle) { submit(failure.action, card: card) } }
            }
            .font(.subheadline.weight(.semibold)).buttonStyle(.borderless).tint(palette.accent)
            .frame(minHeight: 44)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).frame(minHeight: 180)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line).allowsHitTesting(false) }
        .contentShape(Rectangle())
        .accessibilityAction(named: "Handle myself") { open(card) }
        .accessibilityIdentifier("work-decision-" + card.id)
        .modifier(AssignmentSwipe(count: position.count, palette: palette, left: card.left,
                                  canHandOff: card.handoff != nil, locked: false, send: { submit($0, card: card) }))
    }

    private func step(_ label: String, id: String?, icon: String) -> some View {
        Button { if let id { choose(id) } } label: { Image(systemName: icon).frame(width: 44, height: 44) }
            .buttonStyle(.plain).disabled(id == nil).accessibilityLabel(label + " assignment")
    }

    private func choose(_ id: String) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { selected = id }
    }

    private func submit(_ action: DeckAction, card: MobileWork.Decision) {
        outbox.submit(action, for: card.version) {
            switch action {
            case .workshop:
                guard let attempt = card.handoff else { throw WolfpackError.invalidResponse }
                try await client.handOffAssignment(pack: card.pack, attempt: attempt, note: nil)
            case .deny:
                guard let id = card.approval else { throw WolfpackError.invalidResponse }
                try await client.decide(pack: card.pack, card: id, decision: "deny")
            case .cancel:
                if let question = card.question, card.canStopQuestion == true {
                    try await client.stopQuestion(pack: card.pack, card: question.id, version: question.version)
                } else if let stop = card.stop {
                    try await client.stopAssignment(pack: card.pack, thread: card.thread, id: card.task, attempt: stop)
                } else { throw WolfpackError.invalidResponse }
            }
        }
    }
}

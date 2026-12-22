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

public struct WorkDecisionDeck: View {
    private let cards: [MobileWork.Decision]
    private let moving: Int
    private let client: WolfpackClient
    private let palette: WolfpackPalette
    private let outbox: AssignmentOutbox
    private let open: (MobileWork.Decision) -> Void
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
        let visible = cards.filter { outbox.visible($0.version) }
        VStack(alignment: .leading, spacing: 8) {
            if let position = AssignmentDeckPosition(visible.map { $0.version.id }, selected: selected) {
                HStack {
                    Text("Needs you").font(WolfpackType.font(19, relativeTo: .headline, weight: .semibold)).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Text("\(position.index + 1) of \(position.count)").foregroundStyle(palette.quiet).font(.subheadline)
                }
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
                if position.count > 1 {
                    step("Previous", id: position.previous, icon: "chevron.left")
                    step("Next", id: position.next, icon: "chevron.right")
                }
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
                if let failure {
                    Button(failure.action.retryTitle) { submit(failure.action, card: card) }
                } else if card.handoff != nil {
                    Button("Workshop") { submit(.workshop, card: card) }
                }
                if failure == nil, let left = card.left {
                    Button(left.title) { submit(left, card: card) }
                }
                Spacer(minLength: 0)
                Button("Open chat") { open(card) }
            }
            .font(.subheadline.weight(.semibold)).buttonStyle(.borderless).tint(palette.accent)
            .frame(minHeight: 44)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).frame(height: 254)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line).allowsHitTesting(false) }
        .contentShape(Rectangle())
        .accessibilityAction(named: "Handle myself") { open(card) }
        .accessibilityIdentifier("work-decision-" + card.id)
        .modifier(AssignmentSwipe(count: position.count, palette: palette, left: card.left,
                                  canHandOff: card.handoff != nil, locked: false, send: { submit($0, card: card) }))
    }

    private func step(_ label: String, id: String?, icon: String) -> some View {
        Button { selected = id } label: { Image(systemName: icon).frame(width: 44, height: 44) }
            .buttonStyle(.plain).disabled(id == nil).accessibilityLabel(label + " assignment")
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

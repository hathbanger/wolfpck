import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackCouncilsView: View {
    private enum Route: Hashable {
        case list
        case create
        case room(String)
    }

    let pack: String
    let snapshot: PackSnapshot?
    let members: [WolfpackMember]
    let client: WolfpackClient
    let style: CouncilStyle
    let canWrite: Bool
    let canCreateWatchLink: Bool
    let paused: Bool
    let reconnecting: Bool
    let retry: () -> Void
    let refresh: () async -> Void
    let signedOut: () async -> Void
    let draft: (String) -> Binding<String>

    @State private var route: Route = .list
    @State private var showsWatchLinks = false
    @State private var busy = false
    @State private var error: String?
    @State private var awaitingRoom: String?

    private var allowActions: Bool { canWrite && !paused && !reconnecting && !busy }

    var body: some View {
        VStack(spacing: 0) {
            if reconnecting {
                HStack(spacing: 8) {
                    style.caption(snapshot == nil ? "Couldn’t load Councils" : "Council updates delayed")
                    Spacer()
                    style.action("Retry", symbol: "arrow.clockwise", action: retry)
                }
                .padding(.horizontal, 16)
                .background(style.palette.surface)
            }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(style.palette.accent)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("council-error")
            }
            if let snapshot {
                let councils = PackCouncils(snapshot: snapshot)
                switch route {
                case .list:
                    list(councils.series)
                case .create:
                    CouncilCreateForm(members: members, style: style, canSubmit: allowActions, busy: busy,
                                      close: { navigate(.list) }) { name, chair, seats in
                        perform(.create(name: name, chair: chair, seats: seats))
                    }
                case .room(let id):
                    if let series = councils.series.first(where: { $0.sittings.contains { $0.id == id } }),
                       let sitting = series.sittings.first(where: { $0.id == id }) {
                        CouncilRoomView(series: series, sitting: sitting, snapshot: snapshot, members: members, style: style,
                                        canWrite: canWrite, canSubmit: allowActions, busy: busy,
                                        proposal: draft(id + "-proposal"), message: draft(id + "-question"),
                                        close: { navigate(.list) }, select: { navigate(.room($0)) },
                                        openWatchLinks: { showsWatchLinks = true }, perform: perform)
                            .id(sitting.id)
                            .sheet(isPresented: $showsWatchLinks) {
                                CouncilWatchLinksView(pack: pack, thread: sitting.id, title: series.name,
                                                      client: client, style: style, connected: !paused && !reconnecting,
                                                      canCreate: canCreateWatchLink, canRevoke: canWrite,
                                                      signedOut: signedOut)
                            }
                    } else {
                        VStack(alignment: .leading, spacing: 10) {
                            style.back("All councils") { navigate(.list) }
                            if awaitingRoom == id && busy {
                                WolfpackLoadingLine("Opening Council", palette: style.palette)
                            } else {
                                style.caption("This session is unavailable.")
                                style.action("Refresh", symbol: "arrow.clockwise") { Task { await refresh() } }
                            }
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    }
                }
            } else if !reconnecting {
                WolfpackLoadingLine("Opening Councils", palette: style.palette)
                    .padding(16)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .foregroundStyle(style.palette.ink)
        .environment(\.openURL, OpenURLAction { LibraryDocumentRoute.webLink($0) ? .systemAction : .discarded })
    }

    private func list(_ series: [PackCouncils.Series]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 13) {
                HStack {
                    style.heading("Councils", size: 23)
                    Spacer(minLength: 8)
                    if canWrite {
                        style.action("New council", symbol: "plus") { navigate(.create) }
                            .disabled(!allowActions || members.count < 2)
                    }
                }
                if series.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        style.heading("No councils in this Pack")
                        style.caption("Bring wolves together to assess a proposal from several perspectives.")
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .councilSurface(style.palette)
                }
                ForEach(series) { council in
                    if let sitting = council.sittings.last {
                        Button {
                            navigate(.room(sitting.id))
                        } label: {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(alignment: .top, spacing: 10) {
                                    Image(systemName: "building.columns")
                                        .foregroundStyle(style.palette.accent)
                                        .frame(width: 26, height: 28)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 4) {
                                        style.heading(council.name)
                                        style.caption(sitting.caption)
                                    }
                                    Spacer(minLength: 0)
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(style.palette.quiet)
                                        .padding(.top, 5)
                                        .accessibilityHidden(true)
                                }
                                HStack(spacing: 8) {
                                    style.faces(sitting.seats, members: members)
                                    style.caption(status(sitting))
                                }
                            }
                            .padding(13)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .multilineTextAlignment(.leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .councilSurface(style.palette)
                        .accessibilityLabel(council.name)
                        .accessibilityValue(sitting.caption + ", " + status(sitting))
                        .accessibilityIdentifier("council-series-" + council.id)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private func status(_ sitting: PackCouncils.Sitting) -> String {
        if sitting.latest?.hearings.contains(where: \.isOpen) == true { return "Hearing live" }
        return sitting.latest?.status ?? "Ready for a proposal"
    }

    private func navigate(_ destination: Route) {
        guard !busy else { return }
        error = nil
        awaitingRoom = nil
        route = destination
    }

    private func perform(_ action: CouncilAction, completed: @escaping (Bool) -> Void = { _ in }) {
        guard allowActions else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                var arguments = action.arguments
                arguments["pack"] = .string(pack)
                let receipt = try await client.command(action.name, arguments, timeout: 20)
                guard let id = receipt.string, !id.isEmpty else { throw WolfpackError.invalidResponse }
                if action.opensRoom {
                    awaitingRoom = id
                    route = .room(id)
                }
                completed(true)
                await refresh()
                awaitingRoom = nil
            } catch WolfpackError.signedOut {
                await signedOut()
            } catch let failure as WolfpackError {
                if failure.isTransientConnectionFailure || failure == .invalidResponse {
                    await refresh()
                    error = "Couldn’t confirm the request. Check the Council before trying again."
                } else {
                    error = failure.localizedDescription
                }
                completed(false)
            } catch let failure {
                error = failure.localizedDescription
                completed(false)
            }
        }
    }
}

enum CouncilAction {
    struct Member {
        let agent: String
        let lens: String
    }

    case create(name: String, chair: String, seats: [Member])
    case newSession(thread: String, title: String)
    case assess(thread: String, objective: String)
    case report(thread: String)
    case question(thread: String, text: String, key: String, replyTo: String?, evidence: PackCouncils.Point?)

    var opensRoom: Bool {
        switch self {
        case .create, .newSession: true
        default: false
        }
    }

    var name: String {
        switch self {
        case .create: "council"
        case .newSession: "councilSession"
        case .assess: "councilAssess"
        case .report: "councilReport"
        case .question: "message"
        }
    }

    var arguments: [String: JSONValue] {
        switch self {
        case .create(let name, let chair, let seats):
            return ["name": .string(name), "chair": .string(chair), "members": .array(seats.map {
                .object(["agent": .string($0.agent), "lens": .string($0.lens)])
            })]
        case .newSession(let thread, let title):
            return ["thread": .string(thread), "title": .string(title)]
        case .assess(let thread, let objective):
            return ["thread": .string(thread), "objective": .string(objective)]
        case .report(let thread):
            return ["thread": .string(thread)]
        case .question(let thread, let text, let key, let replyTo, let evidence):
            var args: [String: JSONValue] = ["thread": .string(thread), "text": .string(text), "key": .string(key), "client": .string("ios")]
            if let replyTo { args["replyTo"] = .string(replyTo) }
            if let evidence {
                let body = [evidence.title, evidence.detail.map { "Question — " + $0 },
                            evidence.answer.map { "Guest answer — " + $0 }, "Ruling — " + evidence.status.rawValue,
                            evidence.reason.map { "Reason — " + $0 }].compactMap { $0 }.joined(separator: "\n")
                args["copiedQuote"] = .object(["sender": .string("Council docket · Item \(evidence.number)"), "text": .string(body)])
            }
            return args
        }
    }
}

@MainActor
struct CouncilStyle {
    let palette: WolfpackPalette

    func heading(_ text: String, size: CGFloat = 17) -> some View {
        Text(text)
            .font(WolfpackType.font(size, relativeTo: size > 19 ? .title2 : .headline, weight: .semibold))
            .accessibilityAddTraits(.isHeader)
    }

    func caption(_ text: String) -> some View {
        Text(text)
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
    }

    func action(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(palette.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(palette.line) }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    func back(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: "chevron.left")
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.accent)
    }

    func face(_ member: WolfpackMember?, size: CGFloat = 30) -> some View {
        Group {
            if let member { WolfpackFace(color: member.color, glasses: member.glasses) }
            else { Image(systemName: "building.columns").foregroundStyle(palette.quiet) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    func faces(_ seats: [PackCouncils.Seat], members: [WolfpackMember]) -> some View {
        HStack(spacing: -3) {
            ForEach(seats.prefix(5)) { seat in
                face(members.first { $0.id == seat.id }, size: 21)
            }
            if seats.count > 5 {
                Text("+\(seats.count - 5)").font(WolfpackType.font(11, relativeTo: .caption))
            }
        }
        .accessibilityHidden(true)
    }

    func field(_ title: String, text: Binding<String>, axis: Axis = .horizontal) -> some View {
        TextField(title, text: text, axis: axis)
            .font(WolfpackType.font(16, relativeTo: .body))
            .padding(10)
            .frame(minHeight: 44)
            .councilSurface(palette)
            .accessibilityLabel(title)
    }
}

extension View {
    func councilSurface(_ palette: WolfpackPalette) -> some View {
        background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}

import Foundation

/// A Council series contains conversation threads. Each thread may have several
/// assessments, and each assessment may have its own reports and hearings.
public struct PackCouncils: Sendable {
    public struct Series: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let sittings: [Sitting]
    }

    public struct Sitting: Identifiable, Sendable {
        public let id: String
        public let number: Int
        public let title: String
        public let seats: [Seat]
        public let reviews: [Review]
        public let documents: [Document]

        public var latest: Review? { reviews.last }
        public var caption: String { "Session \(number)" + (title.isEmpty ? "" : " · " + title) }

        /// Match the daemon's @name and @lens resolution. Ambiguous handles
        /// must never silently select a different Council member.
        public func mention(for seat: Seat) -> String? {
            func handle(_ text: String) -> String {
                text.lowercased().replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
            }
            return [handle(seat.name), handle(seat.lens)].first { token in
                !token.isEmpty && seats.filter { handle($0.name) == token || handle($0.lens) == token }.map(\.id) == [seat.id]
            }
        }
    }

    public struct Seat: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let lens: String
        public let isChair: Bool
    }

    public struct Document: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let pages: Int?
    }

    public struct Review: Identifiable, Sendable {
        public let id: String
        public let objective: String
        public let phase: String
        public let opened: Double
        public let round: Int?
        public let rounds: Int?
        public let progress: [String: String]
        public let assessments: [Assessment]
        public let reports: [Report]
        public let hearings: [Hearing]
        public let posts: [Post]

        public var isWorking: Bool { ["assessing", "debating", "reporting"].contains(phase) }
        public var status: String {
            switch phase {
            case "assessing": "Assessing proposal"
            case "debating": "Discussing"
            case "reporting": "Writing report"
            case "assessed": reports.isEmpty ? "Assessment ready" : "Report ready"
            case "stopped": "Review stopped"
            default: "Review"
            }
        }
    }

    public struct Assessment: Identifiable, Sendable {
        public let id: String
        public let stance: String
        public let risks: [String]
        public let findings: [Finding]

        public struct Finding: Identifiable, Sendable {
            public let id: Int
            public let claim: String
            public let basis: String?
        }

        public var verdict: String {
            switch stance {
            case "pursue": "Pursue"
            case "revise": "Revise"
            case "reject": "Reject"
            case "need-info": "Needs evidence"
            default: "Replied"
            }
        }
    }

    public struct Report: Identifiable, Sendable {
        public let id: String
        public let markdown: String
        public let version: Int
        public let headline: String?
    }

    public struct Post: Identifiable, Sendable {
        public let id: String
        public let text: String
    }

    public struct Hearing: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let state: String
        public let status: String
        public let isClosing: Bool
        public let points: [Point]

        public var isOpen: Bool { state == "open" }
    }

    public struct Point: Identifiable, Sendable {
        public enum Status: String, CaseIterable, Sendable {
            case open = "Open"
            case answered = "Awaiting ruling"
            case unproven = "Unproven"
            case settled = "Settled"
            case unanswered = "Unanswered"
            case recorded = "Ruling recorded"
        }

        public let id: String
        public let number: Int
        public let title: String
        public let kind: String
        public let owner: String
        public let detail: String?
        public let answer: String?
        public let reason: String?
        public let status: Status
    }

    public let series: [Series]

    public init(snapshot: PackSnapshot) {
        let active = Set(snapshot.threads.map(\.id))
        let agents = Set(snapshot.agents.map(\.id))
        let rows = snapshot.raw

        func group(_ key: String, by field: String) -> [String: [JSONValue]] {
            let entries = (rows[key]?.array ?? []).compactMap { row -> (String, JSONValue)? in
                row[field]?.string.map { ($0, row) }
            }
            return Dictionary(grouping: entries, by: { $0.0 }).mapValues { $0.map { $0.1 } }
        }

        let seats = group("councilMembers", by: "council")
        let sessions = group("councilSessions", by: "council")
        let assessments = group("councilAssessments", by: "session")
        let progress = group("councilMurmurs", by: "session")
        let reports = group("councilReports", by: "session")
        let briefs = group("councilBriefs", by: "report")
        let hearings = group("councilHearings", by: "session")
        let docket = group("councilDocket", by: "hearing")
        let posts = group("councilPosts", by: "session")
        let documents = group("councilArtifacts", by: "council")

        var names: [String: String] = [:]
        var order: [String] = []
        var sittings: [String: [Sitting]] = [:]
        for row in rows["councils"]?.array ?? [] {
            guard let id = row["id"]?.string, active.contains(id),
                  let name = row["name"]?.string else { continue }
            let seriesID = row["series"]?.string ?? id
            if names[seriesID] == nil { order.append(seriesID) }
            names[seriesID] = name
            let members: [Seat] = (seats[id] ?? []).compactMap { member in
                guard member["kind"]?.string == "agent", let id = member["id"]?.string,
                      agents.contains(id), let name = member["name"]?.string else { return nil }
                return Seat(id: id, name: name, lens: member["lens"]?.string ?? "",
                            isChair: member["chair"]?.number == 1 || member["chair"]?.bool == true)
            }
            let reviews: [Review] = (sessions[id] ?? []).compactMap { session in
                guard let reviewID = session["id"]?.string, let objective = session["objective"]?.string,
                      let phase = session["phase"]?.string else { return nil }
                let reviewHearings: [Hearing] = (hearings[reviewID] ?? []).compactMap { hearing in
                    guard hearing["council"]?.string == id, let id = hearing["id"]?.string,
                          let name = hearing["name"]?.string, let state = hearing["state"]?.string else { return nil }
                    return Hearing(id: id, name: name, state: state, status: hearing["status"]?.string ?? "",
                                   isClosing: hearing["closing"]?.number == 1 || hearing["closing"]?.bool == true,
                                   points: (docket[id] ?? []).compactMap(Self.point).sorted { $0.number < $1.number })
                }
                let published: [Report] = (reports[reviewID] ?? []).compactMap { report in
                    guard let id = report["id"]?.string, let text = report["markdown"]?.string else { return nil }
                    return Report(id: id, markdown: text, version: Self.integer(report["version"]) ?? 1,
                                  headline: Self.nonempty(briefs[id]?.first?["headline"]))
                }
                let liveProgress = Dictionary((progress[reviewID] ?? []).compactMap { row -> (String, String)? in
                    guard let id = row["member"]?.string, let text = row["text"]?.string else { return nil }
                    return (id, text)
                }, uniquingKeysWith: { _, last in last })
                let closingPosts: [Post] = (posts[reviewID] ?? []).compactMap { post in
                    guard let id = post["member"]?.string, let text = Self.nonempty(post["text"]) else { return nil }
                    return Post(id: id, text: text)
                }
                return Review(id: reviewID, objective: objective, phase: phase, opened: session["opened"]?.number ?? 0,
                              round: Self.integer(session["round"]), rounds: Self.integer(session["rounds"]),
                              progress: liveProgress, assessments: (assessments[reviewID] ?? []).compactMap(Self.assessment),
                              reports: published, hearings: reviewHearings, posts: closingPosts)
            }
            let artifacts: [Document] = (documents[id] ?? []).compactMap { document in
                guard let id = document["id"]?.string, let name = document["name"]?.string else { return nil }
                return Document(id: id, name: name, pages: Self.integer(document["pages"]))
            }
            sittings[seriesID, default: []].append(Sitting(id: id, number: Self.integer(row["number"]) ?? 1,
                                                           title: row["title"]?.string ?? "", seats: members,
                                                           reviews: reviews, documents: artifacts))
        }
        series = order.compactMap { id in
            guard let name = names[id], let rooms = sittings[id] else { return nil }
            return Series(id: id, name: name, sittings: rooms.sorted { $0.number < $1.number })
        }
    }

    public static func discussion(in snapshot: PackSnapshot, sitting: Sitting) -> [ChatEvent] {
        let seats = Set(sitting.seats.map(\.id))
        return snapshot.events.filter { event in
            event.thread == sitting.id && event.kind == "text" && (event.hidden ?? 0) == 0
                && event.text?.isEmpty == false && (event.isOwner || seats.contains(event.author))
        }
    }

    private static func point(_ row: JSONValue) -> Point? {
        guard let id = row["id"]?.string, let number = integer(row["n"]),
              let title = row["title"]?.string else { return nil }
        let status: Point.Status
        let answer = nonempty(row["answer"])
        switch row["ruling"]?.string {
        case "unproven": status = .unproven
        case "settled": status = .settled
        case "unanswered": status = .unanswered
        case nil: status = answer == nil ? .open : .answered
        default: status = .recorded
        }
        let kind: String
        switch row["kind"]?.string {
        case "blocker": kind = "Blocker"
        case "finding": kind = "Disputed finding"
        default: kind = "Question"
        }
        return Point(id: id, number: number, title: title, kind: kind, owner: row["owner"]?.string ?? "",
                     detail: nonempty(row["detail"]), answer: answer, reason: nonempty(row["reason"]), status: status)
    }

    private static func assessment(_ row: JSONValue) -> Assessment? {
        guard let id = row["member"]?.string, let stance = row["stance"]?.string else { return nil }
        let body = row["body"]
        let findings: [Assessment.Finding] = (body?["findings"]?.array ?? []).enumerated().compactMap { index, item in
            guard let claim = nonempty(item["claim"]) else { return nil }
            return Assessment.Finding(id: index + 1, claim: claim, basis: nonempty(item["basis"]))
        }
        return Assessment(id: id, stance: stance, risks: body?["risks"]?.array?.compactMap(\.string) ?? [], findings: findings)
    }

    private static func integer(_ value: JSONValue?) -> Int? { value?.number.flatMap { Int(exactly: $0) } }

    private static func nonempty(_ value: JSONValue?) -> String? {
        guard let text = value?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }
}

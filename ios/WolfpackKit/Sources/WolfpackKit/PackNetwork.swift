import Foundation

public struct PackNetworkSnapshot: Decodable, Sendable {
    public struct Count: Decodable, Sendable {
        public let state: String
        public let kind: String?
        public let n: Int
    }

    public struct Delivery: Decodable, Identifiable, Sendable {
        public let id: String
        public let state: String
        public let kind: String?
        public let tries: Int
        public let queued: Double?
        public let confirmed: Double?
        public let senderId: String?
        public let recipientId: String?
        public let sender: String?
        public let recipient: String?

        public var date: Date? { (confirmed ?? queued).map { Date(timeIntervalSince1970: $0 / 1000) } }
        public var isMoving: Bool { state == "attempting" || state == "awaiting_receipt" }
        public var status: String {
            switch state {
            case "persisted": "Delivered"
            case "attempting": "Sending"
            case "awaiting_receipt": "Awaiting receipt"
            case "queued": "Queued"
            case "expired": "Expired"
            case "cancelled": "Cancelled"
            default: "Unconfirmed"
            }
        }

        public var label: String {
            switch kind {
            case "receipt": "Receipt"
            case "question": "Question"
            case "answer": "Reply"
            default: "Message"
            }
        }
    }

    public let flow: [Count]
    public let traffic: [Delivery]

    public static let pendingStates: Set<String> = ["queued", "attempting", "awaiting_receipt", "unknown"]

    public var delivered: Int {
        flow.filter { $0.state == "persisted" && $0.kind != "receipt" }.reduce(0) { $0 + $1.n }
    }

    public var pending: Int {
        flow.filter { Self.pendingStates.contains($0.state) && $0.kind != "receipt" }.reduce(0) { $0 + $1.n }
    }
}

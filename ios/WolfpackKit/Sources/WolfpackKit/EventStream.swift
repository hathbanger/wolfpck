import Foundation

/// Splits a text/event-stream into `data:` payloads and decodes the server's event types.
struct EventStreamParser {
    private var pending = ""

    mutating func feed(_ chunk: String) -> [ServerEvent] {
        pending += chunk
        var events: [ServerEvent] = []
        while let range = pending.range(of: "\n\n") {
            let record = String(pending[..<range.lowerBound])
            pending = String(pending[range.upperBound...])
            let data = record.split(separator: "\n").compactMap { line -> Substring? in
                guard line.hasPrefix("data:") else { return nil }
                let value = line.dropFirst(5)
                return value.first == " " ? value.dropFirst() : value
            }.joined(separator: "\n")
            if let event = Self.decode(data) { events.append(event) }
        }
        return events
    }

    static func decode(_ data: String) -> ServerEvent? {
        guard !data.isEmpty, let value = try? JSONDecoder().decode(JSONValue.self, from: Data(data.utf8)),
              let type = value["type"]?.string else { return nil }
        switch type {
        case "hello": return .hello
        case "changed":
            guard let pack = value["pack"]?.string, let rev = value["rev"]?.number else { return nil }
            return .changed(pack: pack, rev: Int(rev))
        case "data":
            guard let pack = value["pack"]?.string else { return nil }
            return .data(pack: pack)
        case "desktopPresence":
            guard let connected = value["connected"]?.bool else { return nil }
            return .desktopPresence(connected: connected)
        default: return .other(type: type)
        }
    }
}

/// The server's short owner-facing summaries, keyed by the reply each one was written for.
public enum OwnerReplySummary {
    /// Takes `conversationWork` rows. A server that sends no summaries leaves every reply as written.
    public static func byReply(_ work: [JSONValue]) -> [String: String] {
        Dictionary(work.compactMap { row -> (String, String)? in
            guard let reply = row["result"]?.string, let summary = row["ownerSummary"]?.string,
                  !summary.isEmpty else { return nil }
            return (reply, summary)
        }, uniquingKeysWith: { first, _ in first })
    }
}

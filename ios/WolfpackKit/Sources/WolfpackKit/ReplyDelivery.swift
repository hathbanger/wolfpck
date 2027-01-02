/// Delivery information belongs alongside the matching reply, even for cached work from older servers.
public enum ReplyDelivery {
    public static func byReply(_ work: [JSONValue]) -> [String: String] {
        Dictionary(work.compactMap { row -> (String, String)? in
            guard let reply = row["result"]?.string, let state = row["deliveryState"]?.string,
                  ["waiting", "blocked", "unverified"].contains(state),
                  let detail = row["deliveryDetail"]?.string, !detail.isEmpty else { return nil }
            return (reply, detail)
        }, uniquingKeysWith: { first, _ in first })
    }
}

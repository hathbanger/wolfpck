import Foundation

public struct CommandCenterCost: Decodable, Sendable {
    public struct CloudUsage: Decodable, Sendable {
        public struct Row: Decodable, Sendable {
            public let scope: String
            public let providerUsd: Double?
            public let checked: Double?
            public let machines: Int
            public let seconds: Int
            public let estimateUsd: Double
            public let pending: Int
        }
        public let month: String
        public let updated: Double
        public let rows: [Row]
    }
    public let cloudUsage: CloudUsage?
    public struct Pool: Decodable, Sendable {
        public let runRateMonthly: Double
        public let runRateDaily: Double
        public let cashFundingMonthly: Double
        public let cash30: Double
        public let prepaid30: Double
        public let estimateMonthly: Double
    }
    public struct Coverage: Decodable, Sendable {
        public struct Window: Decodable, Sendable {
            public let apiReferenceUsd: Double?
            public let reportedUsd: Double?
            public let reportedCostCalls: Int
            public let measured: Int
            public let calls: Int
        }
        public let current: Window
        public let previous: Window
    }
    public struct Evidence: Decodable, Sendable {
        public struct Leader: Decodable, Sendable {
            public let pack: String
            public let member: String
            public let apiReferenceUsd: Double
        }
        public struct Cohort: Decodable, Sendable {
            public struct Sample: Decodable, Sendable {
                public let calls: Int
                public let measured: Int
                public let failed: Int
                public let p50Ms: Double?
                public let p90Ms: Double?
            }
            public let member: String
            public let model: String
            public let current: Sample?
        }
        public let cohorts: [Cohort]?
        public let coverage: Coverage
        public let leaders: [Leader]
    }
    public struct Meter: Decodable, Sendable {
        public struct Recommendation: Decodable, Sendable {
            public struct Change: Decodable, Sendable {
                public let title: String
                public let detail: String
            }
            public let changes: [Change]
            public let target: CommandCenterHome.Target
        }
        public let target: CommandCenterHome.Target
        public let recommendation: Recommendation?
    }
    public struct Evaluation: Decodable, Sendable {
        public struct Sample: Decodable, Sendable {
            public let model: String
            public let attempted: Int
            public let accepted: Int
            public let p50Ms: Double?
            public let p90Ms: Double?
            public let referenceUsd: Double?
        }
        public let subject: String
        public let cases: Int
        public let verdict: String
        public let provenance: String?
        public let baseline: Sample
        public let candidate: Sample
        public let finding: String
        public let referenceReduction: Double?
        public let target: CommandCenterHome.Target
    }
    public let evaluations: [Evaluation]?
    public let entryCount: Int
    public let pool: Pool
    public let priorPool: Pool
    public let attributed: Pool
    public let unallocated: Pool
    public let evidence: Evidence?
    public let meter: Meter?
    public let missing: [String]
    public let error: String?
    public let evidenceError: String?
}

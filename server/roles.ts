import { commandCenterPack } from '../runtime/command-center-id.ts'
import { atLeast, type Role } from './devices.ts'

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean))

// Read-only runtime commands. A viewer may send only these.
export const readCommands = words(`
  packDens hostPermissions snapshot sync history messageSearch taskHistory packs commandCenter chiefForwardOptions peopleDirectory externalConversations externalForwardOptions version discovery modelOptions conversationState ownerInputState workshopState workshopCrewFeed workshopInfo agentArchiveImpact
  chiefIntakeOptions chiefIntakeSource chiefIntakeStatus
  workshopInspect workshopAuditState workshopDependencyState workshopDependencyItems routineState packPullRequestWatches packDashboard packNotificationCounts githubLinkStates deck
  toolkitState toolkitActivity taskTrace taskFeedActivity toolkitEvidence toolkitProfiles toolkitGraph toolkitIntegrations toolkitCodingSettings
  toolkitCodingResult notes readMemory knowledgeList projectDocs projectLibrary libraryRuns runbookCatalog runbookPlan librarianDesk
  librarianQuestions librarianHistory libraryGarden libraryGardenStatus libraryDocument libraryImage knowledgeGuideSource
  citationDetails knowledgeDetail knowledgeSearch embeddingModels agentSkills agentInterviewState agentWorkExamples
  agentInstructionOptions previewAgentInstruction memberInstructions packProjectOverview reviewReadySettings issueRemote repositoryIssues
  repositoryIssueDetail repositoryIssueOptions readAttachment choiceArtifact attachmentSendStatus issueBuilders agentDesign reviewPreview councilWatchList interviewList serverUpdate
  extensionList extensionLinkAllowed ownerPageRead
`)

// Commands that change how a Pack, its tools or its automation are set up. A member may not send these.
export const operatorCommands = words(`
  hostPermissionsCheck hostPermissionsOpen createPack editPack packAlphaSet packSecondSet therapyList therapySession therapyOpen therapyTurn therapyCase therapyCaseRetire therapySubmit therapyApply therapyReject therapyClose therapyVersions therapyRollback therapySettings packThemeSet previewPackWorkspace toolkitMount toolkitHomebase toolkitSettings toolkitAccess toolkitRemove
  toolkitConfigureIntegration toolkitConnectGoogle toolkitConnector toolkitCodingSave toolkitCodingDecide
  workshopCreate workshopAlpha workshopNewPack workshopLatestBuild workshopDependencyScan workshopDependencySourceSave workshopDependencySourceRemove workshopRelease workshopDecide workshopAutonomy workshopBabysitting resetTeam removeMember
  configureSearch enableLibraryCleanup githubTriageAction repositoryIssueAction issueBatchParallel
  issueBatchReviewBots routineSave routineCreate chatRoutineControl workWatchCheckNow approve codexCheckpoint register unshareRelay conversationModel decideDocument
  reviewSubmit importOwnerInputs commandCenterHome councilWatchCreate groupGuestInvite councilSettingsSave councilSetArchived groupSetArchived councilIssueRun councilIssuePost
  setPullRequestWatchMerge
`)

export function roleFor(action: string, pack?: unknown): Role {
  if (action==='wateringHole' || action==='denCreate' || action==='denRoutineCreate') return 'admin'
  if (action.startsWith('therapy')) return 'admin'
  if (action === 'subscriptionRecoverySet' || action === 'modelPlacementSet' || action === 'workshopModelEvaluationRoutineCreate') return 'admin'
  if (action === 'ownerPageRead' || action === 'ownerPageAsk' || action === 'pageLeadSet' || action === 'pageEmbedPoll' || action === 'answerNotificationNotify' || action === 'packCapacityHiringSet') return 'admin'
  if (action === 'routineLeadershipReports' || action === 'workshopImpactReports' || action === 'workshopMemoryFeedback') return 'admin'
  if (action.startsWith('workshopDependency')) return 'admin'
  if (action.startsWith('extension') && !readCommands.has(action)) return 'admin'
  if (action.startsWith('chiefIntake') || (action==='reviewReadySave' || action==='reviewReadyAdopt')) return 'admin'
  if (action==='commandCenter' || action==='commandCenterCost' || action==='commandCenterCostEvidence' || action==='commandCenterSetup' || action==='commandCenterBrief' ||
      action==='externalConversations' || action==='externalForwardOptions' || action==='externalForwardSend' || action==='peopleDirectory' || action==='peopleReview' || action==='peopleFactReview' || action==='peopleInvite' || action==='chiefMessage' || action==='chiefForwardOptions' || action==='chiefForwardReply' || action==='serverUpdateCheck' || action==='serverUpdateRun' || typeof pack==='string' && pack.toLowerCase()===commandCenterPack) return 'admin'
  // Receipt visibility must not outlive permission to send in this conversation.
  if (action === 'attachmentSendStatus') return 'member'
  if (operatorCommands.has(action)) return 'operator'
  if (readCommands.has(action)) return 'viewer'
  return 'member'
}

export const mayRun = (role: Role, action: string, pack?: unknown) => atLeast(role, roleFor(action, pack))

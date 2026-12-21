export { commandCenterPack } from './command-center-id.ts'

// Commands a trusted client may send to the runtime. The desktop shell and wolfpackd both enforce this list.
export const runtimeCommands: ReadonlySet<string> = new Set(
  `
  hostPermissions hostPermissionsCheck hostPermissionsOpen ownerPageRead ownerPageAsk pageLeadSet pageEmbedPoll wateringHole answerNotificationNotify
  commandCenter commandCenterHome commandCenterCost commandCenterCostEvidence commandCenterSetup commandCenterBrief chiefMessage chiefForwardOptions chiefForwardReply peopleDirectory peopleReview peopleInvite externalConversations externalForwardOptions externalForwardSend
  chiefIntakeOptions chiefIntakeSend chiefIntakeSource chiefIntakeStatus chiefIntakeCancel
  council councilAssess councilReport councilSession councilIssue councilSeat councilHearing councilSettingsSave councilSetArchived groupSetArchived councilIssueRun councilIssuePost
  councilHearingEnd groupFormat groupAppearance groupGuestInvite groupGuestEnd councilWatchCreate councilWatchList councilWatchRevoke interviewList interviewCreate serverUpdate serverUpdateCheck serverUpdateRun liveMessageAction packResidentScan packResidentMonitoring
  packResidentReviewSkills issueBatchRecover issueBatchParallel issueBatchReviewBots issueBatchReviews issueBuildRetry
  issueBuilders issueBuilderMessage personalChat conversationState conversationSteer conversationCancel
  conversationStop conversationRetry conversationModel conversationMode subscriptionRecoverySet modelPlacementSet workshopBabysitting workshopAutonomy workshopImpactReports
  workshopSkillScout workshopScoutExample workshopMemoryFeedback workshopUndoMemory ownerInputState saveOwnerInput importOwnerInputs
  agentSkills reviewPreview reviewSubmit workshopState workshopCrewFeed workshopInspect workshopRelease workshopDecide
  workshopFeedback workshopInfo workshopCreate workshopAlpha workshopNewPack workshopLatestBuild toolkitCodingSettings toolkitCodingSave
  toolkitCodingCheck toolkitCodingResult toolkitCodingDecide toolkitConnectGoogle
  managementConnection inboxReview githubTriageAction packNotificationCounts chatRoutineStop chatRoutineControl workWatchCheckNow
  watchStop watchCheck packPullRequestWatches startPullRequestWatch setPullRequestWatchPaused setPullRequestWatchMerge routineState routineLeadershipReports routineSave routineCreate workshopModelEvaluationRoutineCreate routinePause routineRun packDashboard agentDesign
  agentInterviewState agentInterviewTurn agentInterviewApply therapyList therapySession therapyOpen therapyTurn therapyCase therapyCaseRetire therapySubmit therapyApply therapyReject therapyClose therapyVersions therapyRollback therapySettings resetTeam githubLinkStates deck deckClear deckRestore deckResume enterTeam
  answerTeam retryTeam refreshTeamConnections teamReview refreshTeam addRecommendedTeam
  startFirstAssignment packIcon toolkitHomebase toolkitAutoSearch agentPattern agentGlasses
  agentOrder attachFiles attachmentSendStatus readAttachment sendStoredAttachment toolkitConnector toolkitIntegrations
  toolkitConfigureIntegration workHandoff agentWorkExamples toolkitProfiles toolkitReuse toolkitGraph
  toolkitState toolkitTest toolkitActivity taskTrace taskFeedActivity toolkitEvidence toolkitCancel toolkitInclude
  toolkitReindex toolkitRemove toolkitAccess toolkitSettings packs version discovery modelOptions register
  packDens denCreate denRoutineCreate group renameGroup agentInstructionOptions previewAgentInstruction memberInstructions createPack editPack packAlphaSet packSecondSet packThemeSet packCapacityHiringSet
  packProjectOverview reviewReadySettings reviewReadySave reviewReadyAdopt issueRemote repositoryIssues repositoryIssueAction repositoryIssueDetail createDesignReview
  repositoryIssueOptions previewPackWorkspace importDesigns snapshot sync history messageSearch taskHistory notes readMemory saveMemory
  shareMemory knowledgeList projectDocs projectLibrary runbookPlan libraryRuns startRunbook
  enableLibraryCleanup librarianDesk librarianQuestions librarianHistory librarianAsk libraryGarden
  libraryGardenStatus tendLibrary codeGardenRound librarySweep codeGardenPreview runbookCatalog runbookCleanupRound saveRunbookSchema reindexGarden summarizeDocuments libraryDocument libraryImage
  knowledgeGuideSource documentReview decideDocument citationDetails knowledgeConflict
  knowledgeDetail knowledgeSearch embeddingModels configureSearch knowledgeSave knowledgeDismiss
  artifact choiceArtifact agent agentArchiveImpact removeMember restoreMember finishWithReplies finishConsultation recoverRelay
  unshareRelay profile agentProfileEdit agentColor messageVisibility setMessageReaction message pause cancel retry bind cancelSwitch
  review answerInput handOffAssignment choice cancelCard revoke form approve codexCheckpoint workshopAuditState
  workshopAuditScan workshopAuditBrief workshopDependencyState workshopDependencyScan workshopDependencyItems workshopDependencySourceSave workshopDependencySourceRemove
  toolkitMount
  extensionList extensionInspect extensionInstall extensionUpdate extensionRemove extensionEnable extensionPackEnable
  extensionSettings extensionLinkAllowed extensionCall
  `.split(/\s+/).filter(Boolean),
)

// Commands the desktop shell sends for its own native work: app frames, exports, reveal in Finder and .env import.
export const shellCommands: ReadonlySet<string> = new Set([
  'appsOpen', 'appsInstall', 'appsList', 'appsCall', 'appsAction', 'appsItemDetail', 'appsClose', 'appsManage',
  'importSentryPrReviewReceipt', 'firstRun', 'firstRunChecklist', 'secretMetadata', 'messageText', 'councilReportText', 'workshopPackage', 'toolkitResolve', 'toolkitMount', 'toolkitPreviewSourceRename', 'toolkitConfirmSourceRename', 'reviewProof', 'githubSignal', 'deploymentDrain', 'ownerTasks', 'agentMailSettings',
])

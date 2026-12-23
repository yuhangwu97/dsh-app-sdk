# Migrating from 0.12 to 1.0

Version 1.0 keeps the root entrypoint deliberately small: `@yuhangwu97/dsh-app-sdk` exposes **18 runtime values** (plus curated types) for the common single-agent, app, tool, knowledge, orchestration and extension paths. Every other symbol that 0.12 exported from the root now lives on a core subpath barrel or, for console/enterprise APIs, in the separate package [`@yuhangwu97/dsh-app-studio`](studio-package.md). Existing 0.12 code keeps working after a mechanical import rewrite, with six behavioral changes to review: `createApp` is now async, `app.generate` takes positional arguments, extensions can be declared in `dsh.extensions.json` and managed with `dsh-app add`, failures are unified under `DshError` (`AppError` remains an alias), Studio is now the separately installed `@yuhangwu97/dsh-app-studio` package with its own CLI requirements (see [Studio package migration](#studio-package-migration)), and custom approval routers with `plan` must declare an explicit `planRoute` (the implicit `replenishStock` fallback was removed; see [Workflow and tool-approval additions](#workflow-and-tool-approval-additions)).

See the [README](../README.md), [agent guide](agent-guide.md) and [examples index](../examples/README.md) for the 1.0 usage shape.

## Quick start: run the codemod

```sh
# 1. Dry run: lists files that would change, writes nothing.
npx dsh-app migrate .

# 2. Apply the import rewrite (splits root imports into subpath imports).
npx dsh-app migrate . --write

# 3. Also await pending createApp(...) calls in files that import createApp from the SDK.
npx dsh-app migrate . --write --await
```

From a source checkout, `node scripts/migrate.mjs . --write --await` runs the same codemod against the built `dist/` output (run `npm run build:core` first). The codemod is described in detail under [Codemod reference](#codemod-reference).

## What stays on the root entrypoint (18 runtime values)

| Symbol | Purpose |
| --- | --- |
| `AppError` | Alias of `DshError`; typed error with `code`, `hint`, `docUrl`, `retryable`, `status` and optional `requestId`. Every SDK failure uses it. |
| `askKnowledge` | Citation-checked knowledge answer. |
| `createAgent` | Layer 1 single-agent API (`ready`, `run`, `stream`, `generate`). |
| `createAgentTeam` | Multi-agent team orchestration. |
| `createApp` | Unified app factory (single-op, composed, integrated); **now async**. |
| `createMemory` | Conversation memory store. |
| `DshError` | Unified error class (root; `AppError` is an alias) with stable `code`, `hint`, `docUrl`, `retryable` and `status`. See [Errors](errors.md). |
| `identity` | Create a validated `Principal`. |
| `loadDshPlugin` | Load one reviewed DSH plugin. |
| `loadExtensions` | Load reviewed skills/plugins/manifests/MCP/tools from options or `dsh.extensions.json`. |
| `loadSkill` | Load an Agent Skill from a directory. |
| `markdownKnowledge` | In-memory Markdown knowledge base. |
| `mcpTool` | Wrap an MCP client tool as a `BusinessTool`. |
| `memoryCheckpointStore` | In-memory workflow checkpoint store. |
| `textKnowledge` | In-memory plain-text knowledge base. |
| `tool` | Declare a host-authorized business tool. |
| `workflow` | Compose steps into a workflow. |
| `z` | Zod re-export for tool and output schemas. |

Curated types that also stay on the root entrypoint: `AgentEvent`, `AgentGenerateOptions`, `AgentOptions`, `AgentResult`, `AgentStreamOptions`, `AgentTeam`, `AnswerOptions`, `App`, `AppConfig`, `AppEvent`, `AppExtensions`, `AppOptions`, `AppOutcome`, `AppPreset`, `ApprovalOptions`, `BusinessTool`, `CheckpointResult`, `CheckpointStore`, `Code`, `CompletedRun`, `ComposedApp`, `ComposedConfig`, `Context`, `ConversationMemory`, `DshApp`, `DshErrorCode`, `DshErrorOptions`, `DshPluginOptions`, `ExtensionLock`, `ExtensionOptions`, `HostModel`, `HostStep`, `HostStepRequest`, `HostStepResult`, `IntegratedApp`, `IntegratedConfig`, `Knowledge`, `LockedExtensionOptions`, `MarkdownDocument`, `MarkdownKnowledge`, `McpClient`, `McpExtensionConfig`, `McpToolOptions`, `McpV1Client`, `MemoryOptions`, `MemoryScope`, `MemorySnapshot`, `MemoryTurn`, `Model`, `ModelUsage`, `Passage`, `Plugin`, `PresetConfig`, `Principal`, `Report`, `Review`, `RunStatus`, `RunTrace`, `RuntimeEvent`, `RuntimeEventSink`, `Skill`, `SkillInfo`, `TeamOptions`, `TraceSink`, `Workflow`. Types are not counted as runtime exports.

## Import mapping

The codemod applies this frozen map automatically. It covers every symbol the 0.12 root entrypoint exported that is not in the 18-symbol root above. Values and type-only symbols are listed separately; both move to the same package/subpath specifier. Rows whose target is `@yuhangwu97/dsh-app-studio` are the Studio split: those symbols come from the separate Studio package (`0.12.0`), not from core `/tooling`.

### Runtime values

| Old root symbol | 1.0 import |
| --- | --- |
| `inspectDshPlugin` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `isSkill` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `listSkills` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `loadApprovedPlugins` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `loadLockedExtensions` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `loadPlugins` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `loadSkillSet` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `DagError` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `approvalCheckpoint` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `createToolApprovals` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `dag` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `durableWorkflow` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `SyncConflictError` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `createSyncBatches` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `difyKnowledge` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `documentToMarkdown` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `evaluateRetrieval` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `importDocument` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `ragDocumentId` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `ragflowKnowledge` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `rerankKnowledge` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `syncKnowledge` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `businessBindings` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `businessHttp` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `businessTools` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `defineConnector` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `dingtalkUserTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `expenseStatusFields` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `expenseStatusTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `feishuDocumentTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `finance` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `giteaIssueTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `hr` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `inspectConnectorApi` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `inventory` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `listBusinessOperations` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `mergeBusinessFeatures` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `openApiGetTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `openapi` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `orderStatusFields` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `orderStatusTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `postgresLookupTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `previewMappedRecord` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `procurement` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `readConnector` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `sales` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `service` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `wecomDepartmentTool` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `budgetEntryLimit` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createAuditJournal` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createBudget` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createBudgetRouter` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createKnowledgeGovernance` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createKnowledgeRegistry` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createModelCostAccount` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createOrganizationPolicy` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createOtelTraceSink` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createPrometheusCollector` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createTenantQuota` | `@yuhangwu97/dsh-app-sdk/governance` |
| `createTenantUsageMonitor` | `@yuhangwu97/dsh-app-sdk/governance` |
| `enterpriseIdentity` | `@yuhangwu97/dsh-app-sdk/governance` |
| `estimateMicrounits` | `@yuhangwu97/dsh-app-sdk/governance` |
| `estimateTokenCost` | `@yuhangwu97/dsh-app-sdk/governance` |
| `memoryPrompt` | `@yuhangwu97/dsh-app-sdk/governance` |
| `modelCostValidation` | `@yuhangwu97/dsh-app-sdk/governance` |
| `organizationLookup` | `@yuhangwu97/dsh-app-sdk/governance` |
| `compareAppEvaluations` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `createAppTasks` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `createHttpHandler` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `createTenantGateway` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `defineApproval` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `evaluateApp` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `oauthIntrospection` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `resolvePreset` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `stockReplenishment` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `allowConnectorList` | `@yuhangwu97/dsh-app-studio` |
| `billingSchema` | `@yuhangwu97/dsh-app-studio` |
| `callPluginTool` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `checkBilling` | `@yuhangwu97/dsh-app-studio` |
| `checkDirectory` | `@yuhangwu97/dsh-app-studio` |
| `checkExternalKnowledge` | `@yuhangwu97/dsh-app-studio` |
| `checkKnowledgeReadiness` | `@yuhangwu97/dsh-app-studio` |
| `checkLiveModel` | `@yuhangwu97/dsh-app-studio` |
| `checkPluginBatch` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `checkRestore` | `@yuhangwu97/dsh-app-studio` |
| `checkSustainedLoad` | `@yuhangwu97/dsh-app-studio` |
| `connectorFields` | `@yuhangwu97/dsh-app-studio` |
| `createConsoleHandler` | `@yuhangwu97/dsh-app-studio` |
| `createEnterpriseConsole` | `@yuhangwu97/dsh-app-studio` |
| `createEnterpriseSessions` | `@yuhangwu97/dsh-app-studio` |
| `createEnterpriseSso` | `@yuhangwu97/dsh-app-studio` |
| `createLibraryVectors` | `@yuhangwu97/dsh-app-studio` |
| `createModelCostHandler` | `@yuhangwu97/dsh-app-studio` |
| `createModelGateway` | `@yuhangwu97/dsh-app-studio` |
| `createModelLedger` | `@yuhangwu97/dsh-app-studio` |
| `createMultiTenantConsoleHandler` | `@yuhangwu97/dsh-app-studio` |
| `createPilotTool` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `createPostgresModelLedger` | `@yuhangwu97/dsh-app-studio` |
| `createPublishedAppHandler` | `@yuhangwu97/dsh-app-studio` |
| `createSharedEnterpriseSso` | `@yuhangwu97/dsh-app-studio` |
| `createStudioBudget` | `@yuhangwu97/dsh-app-studio` |
| `createStudioConnectors` | `@yuhangwu97/dsh-app-studio` |
| `createStudioQueue` | `@yuhangwu97/dsh-app-studio` |
| `createStudioScheduler` | `@yuhangwu97/dsh-app-studio` |
| `defaultCommunityIndex` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `defaultGithubIndex` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `describePluginTools` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `designConnector` | `@yuhangwu97/dsh-app-studio` |
| `diagnoseExternalKnowledge` | `@yuhangwu97/dsh-app-studio` |
| `directorySchema` | `@yuhangwu97/dsh-app-studio` |
| `dshWorksIndex` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `enterprisePilots` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `enterpriseReportHtml` | `@yuhangwu97/dsh-app-studio` |
| `externalKnowledgeDiagnosticSchema` | `@yuhangwu97/dsh-app-studio` |
| `externalKnowledgeSchema` | `@yuhangwu97/dsh-app-studio` |
| `installCommunityPlugin` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `liveModelSchema` | `@yuhangwu97/dsh-app-studio` |
| `loadProfilePlugins` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `packStudioTemplate` | `@yuhangwu97/dsh-app-studio` |
| `parseEnterpriseReport` | `@yuhangwu97/dsh-app-studio` |
| `parseStudioConnectorSettings` | `@yuhangwu97/dsh-app-studio` |
| `parseStudioKnowledgeSettings` | `@yuhangwu97/dsh-app-studio` |
| `parseStudioTemplate` | `@yuhangwu97/dsh-app-studio` |
| `pilotFixture` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `postgresModelLedgerSchema` | `@yuhangwu97/dsh-app-studio` |
| `postgresSettlementMigration` | `@yuhangwu97/dsh-app-studio` |
| `productionSchema` | `@yuhangwu97/dsh-app-studio` |
| `provisionEnterpriseTenant` | `@yuhangwu97/dsh-app-studio` |
| `restoreCommunityPlugins` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `restoreSchema` | `@yuhangwu97/dsh-app-studio` |
| `searchCommunityPlugins` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `searchGithubPlugins` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `searchPluginDirectory` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `searchPluginMarket` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `searchPlugins` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `settlementPeriod` | `@yuhangwu97/dsh-app-studio` |
| `signStudioWebhook` | `@yuhangwu97/dsh-app-studio` |
| `studioMetrics` | `@yuhangwu97/dsh-app-studio` |
| `sustainedLoadSchema` | `@yuhangwu97/dsh-app-studio` |
| `verifyEnterprise` | `@yuhangwu97/dsh-app-studio` |
| `verifyPilot` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `verifyProduction` | `@yuhangwu97/dsh-app-studio` |
| `verifyStudioWebhook` | `@yuhangwu97/dsh-app-studio` |
| `withStudioDispatch` | `@yuhangwu97/dsh-app-studio` |
| `wizardRecipe` | `@yuhangwu97/dsh-app-studio` |
| `patroniEtcdAuthority` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresCheckpointStore` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresConsoleSchema` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresHaPool` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresHaSchema` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresKeywordIndex` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresKnowledge` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresPatroniSchema` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `postgresSchema` | `@yuhangwu97/dsh-app-sdk/postgres` |

### Types

| Old root type | 1.0 import |
| --- | --- |
| `ApprovedPluginOptions` | `@yuhangwu97/dsh-app-sdk/runtime` |
| `ApprovalDraft` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `ApprovalRouter` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `ApprovalStatus` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `Assignment` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `Dag` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DagContext` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DagNodeOptions` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DagTrace` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `Delegation` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DurableContext` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DurableOptions` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DurableProgress` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DurableWorkflow` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `PendingApproval` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `ToolApprovalOptions` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `ToolApprovalResult` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `ToolReview` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| `DocumentInput` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `DocumentSource` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `IngestionPolicy` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `KnowledgeChange` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `RagFlowKnowledgeOptions` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `RagKnowledgeOptions` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `Reranker` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `RetrievalCase` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `SyncBatchOptions` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `SyncBatchProgress` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `SyncOptions` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `SyncReport` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `SyncRequest` | `@yuhangwu97/dsh-app-sdk/knowledge` |
| `BusinessDomain` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessFeature` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessGateway` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessHttpOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessIdentity` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessInput` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessOperation` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessOperations` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `BusinessResult` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ConnectorMapping` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ConnectorMappings` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ConnectorOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ConnectorPolicy` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ExpenseStatusOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `GiteaIssueOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `HttpConnectorPolicy` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `IdentityGateway` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `OpenApiGetOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `OpenApiOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `OpenApiWrite` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `OrderStatusOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `PostgresLookupOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `ReadConnectorOptions` | `@yuhangwu97/dsh-app-sdk/connectors` |
| `AuditEntry` | `@yuhangwu97/dsh-app-sdk/governance` |
| `AuditJournal` | `@yuhangwu97/dsh-app-sdk/governance` |
| `AuditOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `AuditRecord` | `@yuhangwu97/dsh-app-sdk/governance` |
| `BudgetOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `EnterpriseIdentity` | `@yuhangwu97/dsh-app-sdk/governance` |
| `EnterpriseIdentityOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `GovernanceOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `KnowledgeFeedback` | `@yuhangwu97/dsh-app-sdk/governance` |
| `KnowledgeVersion` | `@yuhangwu97/dsh-app-sdk/governance` |
| `ModelRoute` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OfficeMember` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OrganizationMember` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OrganizationOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OrganizationProvider` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtelTraceSink` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtelTraceSinkOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpAnyValue` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpExportTraceServiceRequest` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpKeyValue` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpResourceSpans` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpSpan` | `@yuhangwu97/dsh-app-sdk/governance` |
| `OtlpStatus` | `@yuhangwu97/dsh-app-sdk/governance` |
| `PrometheusCollector` | `@yuhangwu97/dsh-app-sdk/governance` |
| `PrometheusCollectorOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `TenantQuota` | `@yuhangwu97/dsh-app-sdk/governance` |
| `TenantUsageOptions` | `@yuhangwu97/dsh-app-sdk/governance` |
| `TenantUsageSnapshot` | `@yuhangwu97/dsh-app-sdk/governance` |
| `TokenRates` | `@yuhangwu97/dsh-app-sdk/governance` |
| `UsageAlert` | `@yuhangwu97/dsh-app-sdk/governance` |
| `AppContextOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppContextUsage` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppEvaluationCase` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppEvaluationOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppEvaluationReport` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskReceipt` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskRef` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskRequest` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskResult` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskScheduler` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AppTaskStatus` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AskForm` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `AskUser` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ChatResult` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationAnswers` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationApproval` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationContext` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationDecision` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationList` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationMetering` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationQuestion` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationReceipt` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationSnapshot` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationStep` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ConversationTurn` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `GatewayEvent` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `HealthCheckOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `HttpOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxDecision` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxEvent` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxFilter` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxItem` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxPage` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `InboxView` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `IntrospectionOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `OperationTenantOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `PresetApp` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `PurchaseDemand` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `PurchaseQuote` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `QuestionField` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `ReplenishmentOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `StockNotice` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `StockRequest` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `TenantConfig` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `TenantOptions` | `@yuhangwu97/dsh-app-sdk/gateway` |
| `KnowledgeRegistry` | `@yuhangwu97/dsh-app-sdk/contracts` |
| `BillingCheck` | `@yuhangwu97/dsh-app-studio` |
| `CommunityInstallOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `CommunityPluginMatch` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `CommunitySearchOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `ConsoleAction` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleApiKeyAction` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleHttpOptions` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleMember` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleModelAction` | `@yuhangwu97/dsh-app-studio` |
| `ConsolePolicy` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleSeed` | `@yuhangwu97/dsh-app-studio` |
| `ConsoleSubmission` | `@yuhangwu97/dsh-app-studio` |
| `DirectoryCheck` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseCheck` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseConsole` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseProvisionOptions` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseReport` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseSession` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseSessionOptions` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseSessionTenant` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseSso` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseSsoOptions` | `@yuhangwu97/dsh-app-studio` |
| `EnterpriseVerification` | `@yuhangwu97/dsh-app-studio` |
| `EvaluationAction` | `@yuhangwu97/dsh-app-studio` |
| `ExternalKnowledgeCheck` | `@yuhangwu97/dsh-app-studio` |
| `ExternalKnowledgeDiagnosticInput` | `@yuhangwu97/dsh-app-studio` |
| `ExternalKnowledgeDiagnosticResult` | `@yuhangwu97/dsh-app-studio` |
| `GithubPluginMatch` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `GithubSearchOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `LibraryInspection` | `@yuhangwu97/dsh-app-studio` |
| `LibraryInspectionResult` | `@yuhangwu97/dsh-app-studio` |
| `LibraryVectorOptions` | `@yuhangwu97/dsh-app-studio` |
| `LiveModelCheck` | `@yuhangwu97/dsh-app-studio` |
| `MarketMatch` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `ModelBill` | `@yuhangwu97/dsh-app-studio` |
| `ModelCostScope` | `@yuhangwu97/dsh-app-studio` |
| `ModelGatewayOptions` | `@yuhangwu97/dsh-app-studio` |
| `ModelGatewayRoute` | `@yuhangwu97/dsh-app-studio` |
| `ModelLedger` | `@yuhangwu97/dsh-app-studio` |
| `ModelLedgerRow` | `@yuhangwu97/dsh-app-studio` |
| `ModelManagementOptions` | `@yuhangwu97/dsh-app-studio` |
| `MultiTenantConsoleHttpOptions` | `@yuhangwu97/dsh-app-studio` |
| `ObservationJournalConfig` | `@yuhangwu97/dsh-app-studio` |
| `PilotOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginBatchEntry` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginBatchOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginBatchResult` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginCallOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginDirectoryOptions` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PluginToolInfo` | `@yuhangwu97/dsh-app-sdk/tooling` |
| `PostgresSettlement` | `@yuhangwu97/dsh-app-studio` |
| `ProductionConfig` | `@yuhangwu97/dsh-app-studio` |
| `ProductionOptions` | `@yuhangwu97/dsh-app-studio` |
| `PublishedAppHttpOptions` | `@yuhangwu97/dsh-app-studio` |
| `SharedEnterpriseSso` | `@yuhangwu97/dsh-app-studio` |
| `SharedSsoOptions` | `@yuhangwu97/dsh-app-studio` |
| `StudioBudgetConfig` | `@yuhangwu97/dsh-app-studio` |
| `StudioBudgetRef` | `@yuhangwu97/dsh-app-studio` |
| `StudioBudgetSummary` | `@yuhangwu97/dsh-app-studio` |
| `StudioConnectorBinding` | `@yuhangwu97/dsh-app-studio` |
| `StudioConnectorListing` | `@yuhangwu97/dsh-app-studio` |
| `StudioContext` | `@yuhangwu97/dsh-app-studio` |
| `StudioDispatchProvider` | `@yuhangwu97/dsh-app-studio` |
| `StudioExtension` | `@yuhangwu97/dsh-app-studio` |
| `StudioInvocation` | `@yuhangwu97/dsh-app-studio` |
| `StudioMetricsQuery` | `@yuhangwu97/dsh-app-studio` |
| `StudioOptions` | `@yuhangwu97/dsh-app-studio` |
| `StudioPlugin` | `@yuhangwu97/dsh-app-studio` |
| `StudioPreview` | `@yuhangwu97/dsh-app-studio` |
| `StudioProvider` | `@yuhangwu97/dsh-app-studio` |
| `StudioQueue` | `@yuhangwu97/dsh-app-studio` |
| `StudioQueueCommand` | `@yuhangwu97/dsh-app-studio` |
| `StudioQueueConfig` | `@yuhangwu97/dsh-app-studio` |
| `StudioQueueOptions` | `@yuhangwu97/dsh-app-studio` |
| `StudioScheduleCommand` | `@yuhangwu97/dsh-app-studio` |
| `StudioScheduler` | `@yuhangwu97/dsh-app-studio` |
| `StudioSchedulerOptions` | `@yuhangwu97/dsh-app-studio` |
| `StudioStep` | `@yuhangwu97/dsh-app-studio` |
| `StudioTemplate` | `@yuhangwu97/dsh-app-studio` |
| `StudioWebhookHeaders` | `@yuhangwu97/dsh-app-studio` |
| `StudioWebhooks` | `@yuhangwu97/dsh-app-studio` |
| `EmbeddingModel` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PatroniEtcdOptions` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PostgresCheckpointStore` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PostgresHaRoute` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PostgresKnowledge` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PostgresOptions` | `@yuhangwu97/dsh-app-sdk/postgres` |
| `PostgresPool` | `@yuhangwu97/dsh-app-sdk/postgres` |

### Grouped example

Before (0.12):

```ts
import { createAgent, createHttpHandler, createTenantGateway, postgresKnowledge, searchPlugins } from '@yuhangwu97/dsh-app-sdk'
```

After (1.0), grouped by the subpath each symbol moved to:

```ts
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { postgresKnowledge } from '@yuhangwu97/dsh-app-sdk/postgres'
import { searchPlugins } from '@yuhangwu97/dsh-app-sdk/tooling'
```

The other declared subpaths remain available for direct use: `/app`, `/client`, `/testing`, `/native`, `/vercel`, `/capabilities`. Core also exports `./package.json` and an explicit whitelist of 44 `./internal/<path>.js` entries used by Studio's compiled imports (61 `exports` entries total: root + 15 subpaths + `./package.json` + 44 internal; no `./internal/*` wildcard); `internal` is a sibling-package bridge and is not public API. `/capabilities` is the capability layer (native read-only web, outbound notifications, tool-capable DSH plugin adoption under `dsh.capabilities.json`); see [Capabilities](capabilities.md).

Studio symbols (console and enterprise APIs) move to the separate Studio package, whether 0.12 code imported them from the root or from `/tooling`:

```ts
// 0.12 (root or /tooling)
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-sdk/tooling'
// 0.12.0+
import { createEnterpriseConsole } from '@yuhangwu97/dsh-app-studio'
```

### Removed from the root entrypoint

- **Studio** (admin console handlers and `createEnterpriseConsole`, publishing, connector design and releases, model gateway/budgets/ledgers, queues/schedules/webhooks, enterprise and production verifiers, Studio templates): use `@yuhangwu97/dsh-app-studio` (separate package since `0.12.0`; see [Studio package migration](#studio-package-migration)).
- **Core tooling** (pilots, plugin catalog/directory/community/GitHub search/install, `callPluginTool`, batch validation, local debugger, `add`/`migrate` helpers): use `@yuhangwu97/dsh-app-sdk/tooling`.
- **PostgreSQL adapters** (`postgresKnowledge`, `postgresCheckpointStore`, `postgresSchema`, `postgresKeywordIndex`, `postgresHaPool`, `postgresHaSchema`, `postgresPatroniSchema`, `postgresConsoleSchema`, `patroniEtcdAuthority`, and their types): use `@yuhangwu97/dsh-app-sdk/postgres`. `@yuhangwu97/dsh-app-sdk/knowledge` also re-exports the knowledge-side PostgreSQL adapter.
- Everything in the mapping tables above is gone from the root: importing it from `@yuhangwu97/dsh-app-sdk` fails type-checking and is `undefined` at runtime.

## `createApp` is async and unified

`createApp` is now a single async factory that accepts single-operation (`mode`), composed and integrated/preset configurations, including `extensions`. Every shape returns one `DshApp` object.

```ts
// 0.12
const app = createApp({ mode: 'single', tools, model })
// 1.0
const app = await createApp({ mode: 'single', tools, model })
```

The unified `DshApp` exposes:

| Member | Notes |
| --- | --- |
| `handler` | `RequestListener` for every app shape. |
| `run(session, input, options?)` | Runs one turn; composed/integrated and single-op both supported. |
| `generate(session, input, { output, ... })` | **Positional signature** (was `generate({ session, input, output })`). Composed/integrated only; single-op throws `NOT_CONFIGURED`. |
| `stream(session, input, options?)` | Streaming runs; composed/integrated only. |
| `streamText`, `approvalStatus`, `resume(session, runId, review)` | Composed/integrated only; single-op throws `NOT_CONFIGURED`. |
| `listen(port?)` | Loopback `127.0.0.1` HTTP server for every app kind. |
| `close()` | Closes listeners and app-owned resources. |
| `inbox`, `replenish`, `tasks`, `conversations` | Integrated apps keep these extras. |

`generate` migration:

```ts
// 0.12
const result = await app.generate({ session, input, output: schema })
// 1.0
const result = await app.generate(session, input, { output: schema })
```

Because `createApp` is async, `--await` in the codemod rewrites pending calls:

- `= createApp(` → `= await createApp(`
- `return createApp(` → `return await createApp(`
- `createApp(...).run(...)` → `(await createApp(...)).run(...)` (member chains are wrapped; a non-null member call such as `createApp(...)!.run(...)` becomes `(await createApp(...))!.run(...)`)
- `createApp(...)!.then(...)`, `.catch(...)` and `.finally(...)` are left unchanged (they already handle the promise or its rejection)
- Calls inside non-async scopes are left unchanged: function declarations and expressions, class/object methods, getters and setters, block and expression arrows, class field initializers and static blocks. Top-level calls and calls whose innermost enclosing scope is async — `async` functions/methods/arrows, including `static async`, async expression arrows, sync functions containing nested async, and TypeScript return types — are rewritten. Already-awaited calls and calls inside files that do not import `createApp` from the SDK are left unchanged.

## Extensions: `dsh.extensions.json` and `dsh-app add`

Extensions can now be declared in a trusted `dsh.extensions.json` file and loaded by `loadExtensions(path)`, `createAgent({ extensions: path })` or `createApp({ extensions: path })`.

```json
{
  "version": 1,
  "skills": ["./skills/refunds"],
  "plugins": [],
  "manifests": [],
  "mcp": []
}
```

- Allowed keys: `version` (must be `1` when present), `skills`, `plugins`, `manifests`, `mcp`; unknown keys are rejected. The file must be a JSON object of at most 1 MiB. Relative paths resolve against the config file directory.
- Programmatic `tools` functions cannot be expressed in JSON: pass `tools` through `ExtensionOptions` in code.
- MCP entries are validated and converted to `BusinessTool[]`; their authority defaults to tenant `local`. Production hosts should grant MCP tools through programmatic `mcpTool` for custom tenant/user policy.
- The config file and referenced plugins/skills/MCP servers are trusted host input: plugins and MCP servers execute with host privileges. Review them before enabling.

Manage the config with:

| Command | Purpose |
| --- | --- |
| `dsh-app add plugin <package[@version]\|github:owner/repo[/dir][#sha]> --dry-run\|--trust [--index] [--options]` | Preview or install a pinned community plugin. |
| `dsh-app add skill <path> [--config file]` | Validate a skill directory and add it to `skills` in `dsh.extensions.json` (default `./dsh.extensions.json`). |
| `dsh-app add mcp <url \| command [args...]> [--id id] [--config file] [--tools a,b]` | Probe an MCP server, derive local tool names, and upsert its entry in `mcp[]`; fails closed without writing on errors. |
| `dsh-app migrate [dir] [--write] [--await]` | Rewrite 0.12 root imports (see below). |

## Errors: `DshError` (with `AppError` alias)

All SDK failures are `DshError` instances. `AppError` is an alias (`AppError === DshError`), so existing `new AppError(...)`, `instanceof AppError`, subclasses and the `code · detail` message format keep working. Codes are unified in `DshErrorCode`: the 20 previous `Code` values plus the HTTP-only codes `UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` and `TIMEOUT`; `Code` remains a type alias. Each error exposes `code`, `hint`, `docUrl`, `retryable` and `status` (plus optional `requestId` and `cause`), with per-code defaults overridable through the third constructor argument. Branch on `code`/`retryable`; defaults never include secrets or raw upstream bodies. See [Errors](errors.md) for every code, its HTTP status and retry guidance. The root entrypoint now exports 18 runtime values (adds `DshError`).

```js
import { DshError } from '@yuhangwu97/dsh-app-sdk'

try {
  await app.run(session, input)
} catch (error) {
  if (!(error instanceof DshError)) throw error
  console.error(error.code, error.retryable, error.status, error.hint, error.docUrl)
}
```

## Testing: cassettes and `dsh-app test`

`@yuhangwu97/dsh-app-sdk/testing` keeps `scripted` and `frames` and adds an offline toolkit. `cassetteModel(file, options)` returns a host model that replays a recorded JSON cassette by default (`mode: 'replay'`); record once with `{ mode: 'record', upstream }` or `recordModel(file, upstream)` — `upstream` may be a host model/step, `'deepseek'`/`'deepseek-<name>'` (reads `DEEPSEEK_API_KEY`), or an OpenAI-compatible provider `Model` — then replay offline and keyless with `replayModel(file)`. Cassettes are host models (host-mode agents only, no DSH plugins), store only model outputs (`{ version: 1, steps: [{ text } | { tool, args }] }`, at most 1 MiB) and replay steps in order without re-validating prompts or tools, so assert receipts with `expectToolCall(name)(result)` (throws `MISSING_RECEIPT` when the tool did not run). `dsh-app test [pattern] [--json]` discovers `**/*.agent.test.{mjs,js,ts}` and runs them with Node's test runner without model keys or network. See [Testing](testing.md) for the cassette format, modes, options and limitations.

## Studio package migration

Starting with `0.12.0`, Studio is a separate package, [`@yuhangwu97/dsh-app-studio`](studio-package.md), released at the same version as the core SDK (`0.12.0`). The core SDK is now a small runtime library and keeps **18 root runtime exports** (unchanged by the split; `DshError` was added earlier in `0.12.0`). Console and enterprise APIs that 0.12 exported from the root or from `@yuhangwu97/dsh-app-sdk/tooling` now come from the Studio package root.

### Install

```sh
npm install --save-exact --ignore-scripts @yuhangwu97/dsh-app-sdk@0.12.0 https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz
```

The core SDK `@yuhangwu97/dsh-app-sdk@0.12.0` is available on npm. Studio, plugin-kit and the browser client are temporarily distributed as versioned [GitHub Release archives](https://github.com/yuhangwu97/dsh-app-sdk/releases/tag/v0.12.0) while their first npm publication is pending. In `0.11.0` Studio shipped inside the core package. From a source checkout, `npm ci --ignore-scripts && npm run build` builds both packages. Studio declares an exact `@yuhangwu97/dsh-app-sdk@0.12.0` dependency.

### Import changes

| Area (formerly `@yuhangwu97/dsh-app-sdk/tooling` or the 0.12 root) | 0.12.0+ package | Representative symbols |
| --- | --- | --- |
| Console, tenants and publishing | `@yuhangwu97/dsh-app-studio` | `createEnterpriseConsole`, `createConsoleHandler`, `createMultiTenantConsoleHandler`, `createPublishedAppHandler`, `startConsoleDemo`, `provisionEnterpriseTenant`, `createEnterpriseSessions`, `createEnterpriseSso`, `createSharedEnterpriseSso` |
| Connector design/releases, libraries and templates | `@yuhangwu97/dsh-app-studio` | `createStudioConnectors`, `designConnector`, `parseStudioConnectorSettings`, `parseStudioKnowledgeSettings`, `createLibraryVectors`, `packStudioTemplate`, `parseStudioTemplate` |
| Model gateway, budgets and ledgers | `@yuhangwu97/dsh-app-studio` | `createModelGateway`, `createStudioBudget`, `withStudioDispatch`, `createModelLedger`, `createPostgresModelLedger`, `createModelCostHandler`, `createSupplierStatement`, `postgresModelLedgerSchema`, `postgresSettlementMigration` |
| Queues, schedules, webhooks and operations | `@yuhangwu97/dsh-app-studio` | `createStudioQueue`, `createStudioScheduler`, `signStudioWebhook`, `verifyStudioWebhook`, `studioMetrics` |
| Enterprise and production verification | `@yuhangwu97/dsh-app-studio` | `verifyEnterprise`, `verifyProduction`, `enterpriseReportHtml`, `parseEnterpriseReport`, `checkKnowledgeReadiness`, `diagnoseExternalKnowledge`, `checkDirectory`, `checkExternalKnowledge`, `checkLiveModel`, `checkBilling`, `checkRestore`, `checkSustainedLoad`, `restoreSchema`, `sustainedLoadSchema`, `productionSchema` |
| Core tooling (stays in core) | `@yuhangwu97/dsh-app-sdk/tooling` | `searchPlugins`, `loadProfilePlugins`, `searchPluginMarket`, `searchCommunityPlugins`, `searchGithubPlugins`, `searchPluginDirectory`, `installCommunityPlugin`, `restoreCommunityPlugins`, `callPluginTool`, `describePluginTools`, `checkPluginBatch`, `enterprisePilots`, `verifyPilot`, `createPilotTool`, `startAppDebugger`, `addSkillCommand`, `addMcpCommand`, `migrateCommand` |

- The full per-symbol list is the two mapping tables above: the 52 runtime-value rows and 68 type rows whose target is `@yuhangwu97/dsh-app-studio` move to Studio; rows targeting `@yuhangwu97/dsh-app-sdk/tooling` (core plugins, pilots and debug helpers) stay in core. The authoritative list is `studio/src/index.ts`.
- Type-only symbols follow the same package: `ConsoleHttpOptions`, `EnterpriseConsole`, `EnterpriseReport`, `EnterpriseVerification`, `ModelGatewayOptions`, `StudioQueue`, `StudioWebhookHeaders` and the other Studio types are exported from `@yuhangwu97/dsh-app-studio`.
- Core subpaths keep their meaning. Core also exports `./package.json` and an explicit whitelist of 44 `./internal/<path>.js` entries; **`@yuhangwu97/dsh-app-sdk/internal/<path>.js` is a sibling-package bridge used by Studio's compiled imports, not public API**, and may change without notice (only the 44 enumerated paths resolve; there is no wildcard). Studio exports only its root (`.`) and `./package.json`.

### CLI commands

`dsh-app` remains in the core package. `console`, `verify --enterprise`, `verify --production`, `diagnose knowledge|knowledge-access` and `init enterprise` dynamically load `@yuhangwu97/dsh-app-studio` and fail with `NOT_CONFIGURED`: `<command> requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio` (or `requires @yuhangwu97/dsh-app-studio@0.12.0 or newer` when the installed package lacks the symbol). Other commands (`doctor`, `dev`, `test`, `migrate`, `add ...`, `plugins ...`, `pilot`, `init office|...`) need only the core package. `dsh-app init enterprise` also needs Studio's `enterprise-web` assets and writes a generated project that depends on a local Studio archive (`file:./dsh-app-studio-0.12.0.tgz`). See [Studio package](studio-package.md#cli-commands-that-require-studio).

### Codemod (`dsh-app migrate`)

`dsh-app migrate` maps Studio symbols to `@yuhangwu97/dsh-app-studio`: a 0.12 root import containing Studio symbols is split into a core root import plus a Studio package import, and a core `/tooling` import containing Studio symbols is repointed to `@yuhangwu97/dsh-app-studio` (mixed imports are split: core `/tooling` symbols stay on `@yuhangwu97/dsh-app-sdk/tooling`, Studio symbols move to Studio). Core root imports and core `/tooling` symbols are otherwise unchanged. Review the generated imports and build; for namespace imports, `require` or other unsupported forms, update them manually (see [Known limitations](#known-limitations-rewrite-manually)).

### Core package contents

The published core tarball is slimmed: it ships `dist`, `examples/templates`, `examples/plugins.json`, `examples/community-plugins.json`, `examples/dsh-plugins.json`, `examples/course.mjs`, `skills/dsh-app-sdk/SKILL.md`, `README.md`, `LICENSE` and `llms.txt`. `docs/`, `apps/`, other `examples/` and other `skills/` files are no longer in the npm package; they live in the [GitHub repository](https://github.com/yuhangwu97/dsh-app-sdk) and on the [documentation site](https://yuhangwu97.github.io/dsh-app-sdk/en/). README and `llms.txt` links use absolute GitHub URLs so they work from npm. The Studio package ships `dist`, `console`, `enterprise-web`, `README.md` and `LICENSE`.

## Plugin kit package

`@yuhangwu97/dsh-app-plugin-kit` (`0.12.0`) is a new plugin-author and CI package (`plugin-kit/`, `dsh-plugin` CLI), not part of the core root or the `/tooling` symbol move:

- **Nothing moved out of core for plugin authoring.** `dsh-app plugins verify` and `dsh-app plugins report` stay in the core CLI with the same `schemaVersion: 1` report output and `--profile` support. The verification/report engine was extracted from `src/tooling/cli.ts` into `src/tooling/plugins/verify.ts`, and core `/tooling` additionally exports `verifyPluginEntries`, `verifyPluginManifest`, `checkPluginEntries`, `pluginReport`, `pluginReportMarkdown`, `pluginEnvironment`, `nodeSupport`, `nodeSupportsDsh`, `resolvePluginManifestInput`, `resolvePluginReportInput`, `parsePluginReport`, `readPluginReport`, `NODE_MINIMUM`, `DSH_NODE_MINIMUM` and their types. These are additive exports; no imports need to move.
- **New package contract:** `plugin-kit/` 0.12.0, `bin.dsh-plugin` → `dist/cli.js`, exports `.` + `./package.json`, files `dist`/`README.md`/`LICENSE`, `engines.node >=22`, exact `@yuhangwu97/dsh-app-sdk@0.12.0` dependency. `badge`/`matrix` only read JSON reports (Node.js 22+); `test`/`report` run the DSH-backed runtime (Node.js `^24.22.3 || >=26.13.1` and the optional DSH packages installed with the SDK). Root `npm run build` includes `build:plugin-kit`.
- **Codemod:** `dsh-app migrate` needs no plugin-kit rewrite; existing `dsh-app plugins verify|report` calls and imports keep working unchanged. Add `dsh-plugin test|report|badge|matrix` to plugin repositories/CI as described in [Plugin kit](plugin-kit.md). Release automation now publishes four npm archives (core, Studio, plugin-kit, browser client).

## Workflow and tool-approval additions

These 0.12.0 improvements are additive: existing `workflow()`, `durableWorkflow`, `dag` and `approval.required: true` usage keeps working without changes. One breaking edge case remains: custom `approvals.router` callbacks that provide `plan` without `planRoute` now fail with `INVALID_INPUT`.

### `workflow({ durable })`

- Plain `workflow()` is unchanged and still supports `.step(fn)`, `.parallel()`, `.branch()` and `.run()`. `.step(name, fn, options?)` is now accepted; on a plain workflow the name is validated (ASCII letter start, up to 64 characters) but not used for identity, and durable options are ignored. `.approval(...)` on a plain workflow throws `NOT_CONFIGURED` with the hint `approval requires workflow({ durable })`.
- `workflow({ durable: { name, version, store, authorize?, authorizePending? } })` uses the same fluent builder and adds persistence, approval gates, explicit retry and receipt reconciliation. Methods: `.step(fn)` (auto name `step_<n>`) or `.step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })`; `.parallel(tasks, { concurrency?, name?, idempotent? })` and `.branch(test, onTrue, onFalse, { name?, idempotent? })` as composite steps (default names `parallel_<n>` / `branch_<n>`, `idempotent` defaults to `false`); `.approval(name, authorize)` where the predicate receives `{ name, version, runId, owner, reviewer, decision, step }` and is re-checked after restart; `.run(input, who, signal?)` generates a UUID run id and returns `{ runId, status, step, attempt, retryable?, output? }` (`output` only when completed); `.start(runId, input, owner, signal?)`, `.resume`, `.review`, `.retry`, `.reconcile`, `.status` and `.result` keep the `durableWorkflow` signatures. The default `authorize` allows only `owner.tenant === 'local'`; pass explicit callbacks for real tenants.
- Durable behavior delegates to `durableWorkflow` (atomic CAS transitions, plan hashing, no automatic takeover or retry, `readReceipt`/`reconcile`, reviewer re-checks after restart). `durableWorkflow` and `dag` remain exported from `@yuhangwu97/dsh-app-sdk/orchestration` as low-level/advanced APIs. Root exports remain 18. The new builder types `DurableWorkflowBuilder`, `DurableConfig`, `DurableRunResult`, `DurableStepOptions`, `DurableApprovalReview`, `DurableParallelOptions` and `DurableBranchOptions` are exported from `/orchestration`.
- See [Workflows](workflow.md) and [Durable workflows](durable.md).

### Tool approval changes

- `approval.required` (default `true`) accepts literal `true` or a predicate `(input) => boolean | Promise<boolean>`. A predicate that throws or returns a non-boolean fails with `INVALID_INPUT`. It is evaluated on the parsed, non-transforming snapshot only on the initial invocation; finalize, `approvalStatus`, `resume` and `reconcile` never re-evaluate it.
- With approvals configured, `required` returning `false` executes the write directly after `authorize`/`checkAccess` (no durable record or suspension; output validated and limited to 64 KiB; returned as projected output; counted as a completed receipt for `requiredTools`) with deterministic `idempotencyKey = sha256(JSON.stringify([tenant, scope, tool, canonicalArgs]))` and UUIDv4-shaped `runId` from `['direct-run', tenant, scope, tool, canonicalArgs]` (canonical args are recursively key-sorted; `scope` is `approvals.name`, or the tool name when no approvals scope exists).
- Without an approvals scope, `required: false` also executes directly after `authorize`/`checkAccess` and output validation with the same deterministic keys; `required: true` or omitted still fails closed with `NOT_CONFIGURED` (`approval`).
- `summary` is the canonical approval text; `message` remains an accepted alias. Exactly one of them must be a non-blank string or a function returning a summary up to 2,048 characters.
- Receipt lookup: provide exactly one of top-level `readReceipt`, `approval.reconcile`, or top-level `reconcile` (same `(context: ApprovalContext)` signature). Top-level `readReceipt`/`reconcile` without `approval` are rejected with `INVALID_INPUT`, and `readReceipt` inside `approval` is rejected.
- Legacy planner fallback removed: a custom `approvals.router` `plan` callback without an explicit `planRoute` now fails with `INVALID_INPUT` (there is no implicit `replenishStock` trigger). The built-in replenishment preset binds its own `replenishStock` route. `examples/tool-approval.mjs` adds the `auto` action (below-threshold direct execution) alongside `approve`, `reject` and `lost-reply`.
- See [Tool approval](tool-approval.en.md) and [工具级人工审批](tool-approval.md).

### Node.js requirements

- `engines.node` is `>=22` in both `package.json` and `studio/package.json`. Core/host/no-DSH use (including the host model protocol) supports Node.js 22+; the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) requires Node.js `^24.22.3 || >=26.13.1` and is recommended. On Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25), npm skips the optional DSH packages with `EBADENGINE` (DSH 0.3 raised the engine range from `>=24.9.0` to `^24.22.3 || >=26.13.1`; see [DSH plugins](dsh.md#dsh-versions-and-compatibility-matrix)).
- `dsh-app doctor` now works without optional DSH and reports `dshInstalled: false`, `client: null`, `runtime: null`, `profile: 'host'` and warnings. `dsh-app doctor --json` (and the shared environment fields in `plugins inspect`/`verify`/`report` JSON) includes `nodeMinimum: '>=22'`, `dshNodeMinimum: '^24.22.3 || >=26.13.1'`, `nodeSupportsDsh` and, below the DSH 0.3 engine range, `warnings`.
- CI adds a `node22` job to `.github/workflows/dsh-matrix.yml` (doctor without optional DSH plus the DSH-independent test subset on Node 22).

## Codemod reference

```sh
dsh-app migrate [dir] [--write] [--await]
```

- `dir` defaults to the current directory; a single directory is accepted per invocation.
- Default is a **dry run**: nothing is written and the JSON result lists `changed` files.
- `--write` rewrites changed files atomically (temp file + rename in the same directory), preserving file mode.
- `--await` additionally rewrites pending `createApp(...)` calls as described above.
- The result is JSON:

```json
{
  "ok": true,
  "dir": "/path/to/project",
  "files": 42,
  "changed": ["src/app.mjs"],
  "changes": [{ "file": "src/app.mjs", "rewrites": 1, "awaitRewrites": 3 }],
  "written": true,
  "await": true
}
```

`files` is the number of eligible source files scanned; `changed` lists relative POSIX paths in sorted order; `rewrites` counts split import/re-export declarations; `awaitRewrites` counts `createApp` calls changed.

### What the codemod rewrites

- Static named imports: `import { a, b as c } from '@yuhangwu97/dsh-app-sdk'` splits by target subpath, preserving aliases, inline `type` specifiers (`import { type X, Y }`), and `import type { ... }` statements.
- Re-exports: `export { a, b } from '@yuhangwu97/dsh-app-sdk'` and `export type { ... }` are split the same way.
- Root-kept symbols (the 18 runtime values and curated types) stay in the root import; Studio symbols (console/enterprise APIs) move to `@yuhangwu97/dsh-app-studio`, both from root imports and from `@yuhangwu97/dsh-app-sdk/tooling` imports (mixed imports are split; core `/tooling` symbols stay); symbols already imported from other subpaths are untouched; a second run reports `changed: []`.
- `--await` transformations in files that import `createApp` from the SDK root (or `/gateway` or `/app`).

### Limits and safety

- Scans `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.jsx`; skips `node_modules`, `dist`, `.git`, `.d.ts`/`.d.mts`/`.d.cts` declaration files, files larger than 1 MiB, and symlinks (so nothing outside `dir` can be written).
- Rejects a missing or non-directory path, a filesystem root, and the home directory. Unknown or duplicate flags fail with `INVALID_INPUT`.
- Rewrites are token-based: text inside strings, comments, templates and regex literals is not modified.

### Known limitations (rewrite manually)

- Namespace imports (`import * as sdk from '@yuhangwu97/dsh-app-sdk'` or `.../tooling`), default imports, and dynamic `import('@yuhangwu97/dsh-app-sdk')` are left unchanged.
- `export * from '@yuhangwu97/dsh-app-sdk'` and `export * from '@yuhangwu97/dsh-app-sdk/tooling'` are left unchanged.
- CommonJS `require('@yuhangwu97/dsh-app-sdk')` and `require('@yuhangwu97/dsh-app-sdk/tooling')` are not rewritten.
- Aliased `createApp` imports (`createApp as makeApp`) are not awaited automatically; add `await` where needed.
- Calls passed directly to `assert.rejects(...)` / `assert.throws(...)` or `assert.doesNotReject(...)`, chained with `.then` / `.catch` / `.finally` (including `createApp(...)!.then/.catch/.finally`), or inside any non-`async` scope (function declarations/expressions, class/object methods, getters/setters, block/expression arrows, class field initializers, static blocks) are left unchanged. Calls inside other non-`async` functions are not made valid by `--await`; mark the enclosing function `async` or move the call to module top level.
- `.d.ts` files and files over 1 MiB are skipped; migrate generated declarations by rebuilding and update oversized files by hand.
- Method definitions/type signatures named `createApp` are not treated as calls.

## Verification checklist

1. Run `dsh-app migrate . --write --await` and review `changed` files.
2. `npx tsc --noEmit` (or your project build) to confirm every moved symbol resolves from its subpath; fix namespace/dynamic/`require` imports listed under limitations.
3. Grep for `createApp(` and confirm pending calls are awaited and enclosing functions are async; check member chains use `(await createApp(...)).method(...)`.
4. Update `app.generate({ ... })` call sites to `app.generate(session, input, { output })`.
5. Move skill/MCP/plugin configuration to `dsh.extensions.json` (or pass programmatic `ExtensionOptions`) and load it with `extensions: ...`.
6. Review error handling: `AppError` remains valid as an alias of `DshError`; surface `hint`/`docUrl`/`retryable`/`status` and branch on `code` (see [Errors](errors.md)).
7. Install `@yuhangwu97/dsh-app-studio` alongside the core SDK if the project imports console/enterprise APIs or runs `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge*` or `init enterprise`; confirm those imports come from `@yuhangwu97/dsh-app-studio` and not `@yuhangwu97/dsh-app-sdk/tooling` (see [Studio package](studio-package.md)).
8. Run `dsh-app test` (or your test suite); add a focused test for each edited integration, using `cassetteModel`/`expectToolCall` where a real model step is needed offline (see [Testing](testing.md)).

If you use `import * as sdk` or `require`, the mapping tables above give the exact subpath for each symbol.

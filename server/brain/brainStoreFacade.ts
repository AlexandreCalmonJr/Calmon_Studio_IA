/**
 * Fachada de domínio do `LocalSqliteBrainStore`.
 *
 * Concentra os métodos públicos que apenas delegam aos repositórios SQLite
 * (`repos/*.ts`), mantendo a API histórica do store sem repetir SQL. O store
 * concreto herda desta classe e injeta as instâncias dos repositórios.
 */
import type { AgentCoreConfig, AgentCorePatch, AgentCoreSeedMeta } from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import type { CustomPackDraftInput, ModulePackDefinition } from '../../frontend-antigo/services/store/modulePackEngine.ts';
import type {
  AgentRunModel,
  AgentRunStepModel,
  ChannelBindingModel,
  ChannelProvider,
  RunArtifactModel,
  SandboxSessionModel,
  ScheduledJobModel,
} from './models.ts';
import type { AgentsRepository } from './repos/agentsRepo.ts';
import type {
  AgentPackagesRepository,
  AgentReferenceInput,
  AgentReferenceRecord,
} from './repos/agentPackagesRepo.ts';
import {
  seedAgentPackagesForOwner,
  type AgentPackageSeedReferencesRepo,
  type SeedAgentPackagesResult,
} from './agentPackagesMigration.ts';
import type { AuthRepository, AuthSessionRow, AuthUserRow } from './repos/authRepo.ts';
import type { BrainProfilesRepository } from './repos/brainProfilesRepo.ts';
import type { BrainTransferRepository } from './repos/brainTransferRepo.ts';
import type { ChatRepository } from './repos/chatRepo.ts';
import type { DurableRunsRepository } from './repos/durableRunsRepo.ts';
import type { MaintenanceRepository } from './repos/maintenanceRepo.ts';
import type { PacksRepository } from './repos/packsRepo.ts';
import type { VaultRepository } from './repos/vaultRepo.ts';
import type { WorkspaceMcpRepository } from './repos/workspaceMcpRepo.ts';

export abstract class BrainStoreFacade {
  protected abstract readonly profilesRepo: BrainProfilesRepository;
  protected abstract readonly transferRepo: BrainTransferRepository;
  protected abstract readonly workspaceMcpRepo: WorkspaceMcpRepository;
  protected abstract readonly maintenanceRepo: MaintenanceRepository;
  protected abstract readonly vaultRepo: VaultRepository;
  protected abstract readonly packsRepo: PacksRepository;
  protected abstract readonly agentsRepo: AgentsRepository;
  protected abstract readonly agentPackagesRepo: AgentPackagesRepository;
  protected abstract readonly authRepo: AuthRepository;
  protected abstract readonly chatRepo: ChatRepository;
  protected abstract readonly durableRunsRepo: DurableRunsRepository;

  // ==================== MULTI-BRAIN PROFILES ====================

  public listBrainProfiles() {
    return this.profilesRepo.listBrainProfiles();
  }

  public getActiveBrainProfile() {
    return this.profilesRepo.getActiveBrainProfile();
  }

  public addBrainProfile(input: Parameters<BrainProfilesRepository["addBrainProfile"]>[0]) {
    return this.profilesRepo.addBrainProfile(input);
  }

  public setActiveBrainProfile(id: string) {
    return this.profilesRepo.setActiveBrainProfile(id);
  }

  public updateBrainProfileHealth(
    ...args: Parameters<BrainProfilesRepository["updateBrainProfileHealth"]>
  ) {
    return this.profilesRepo.updateBrainProfileHealth(...args);
  }

  public deleteBrainProfile(id: string) {
    return this.profilesRepo.deleteBrainProfile(id);
  }

  // ==================== DISPOSITIVOS PAREADOS ====================

  public seedPairedDevicesIfEmpty(devices: Parameters<BrainProfilesRepository["seedPairedDevicesIfEmpty"]>[0]) {
    this.profilesRepo.seedPairedDevicesIfEmpty(devices);
  }

  public listPairedDevices() {
    return this.profilesRepo.listPairedDevices();
  }

  public savePairedDevice(device: Parameters<BrainProfilesRepository["savePairedDevice"]>[0]) {
    this.profilesRepo.savePairedDevice(device);
  }

  public revokePairedDevice(id: string) {
    return this.profilesRepo.revokePairedDevice(id);
  }

  // ==================== SINCRONIZAÇÃO DE AGENTES, SKILLS, FLUXOS E CONHECIMENTO ====================

  public syncWorkspaceSnapshot(snapshot: Parameters<BrainTransferRepository["syncWorkspaceSnapshot"]>[0]): void {
    this.transferRepo.syncWorkspaceSnapshot(snapshot);
  }

  // ==================== EXPORTAÇÃO & IMPORTAÇÃO .calmon-pack ====================

  public listKnowledgeDocuments(limit?: number, offset?: number) {
    return this.transferRepo.listKnowledgeDocuments(limit, offset);
  }

  public exportcalmonPack() {
    return this.transferRepo.exportcalmonPack();
  }

  public importcalmonPack(rawPack: unknown) {
    return this.transferRepo.importcalmonPack(rawPack);
  }

  // ==================== BACKUPS REAIS DO SQLITE ====================

  public createSqliteBackup() {
    return this.transferRepo.createSqliteBackup();
  }

  public createSqliteBackupAsync() {
    return this.transferRepo.createSqliteBackupAsync();
  }

  public listBackups() {
    return this.transferRepo.listBackups();
  }

  public listAuditLogs(limit?: number, offset?: number) {
    return this.transferRepo.listAuditLogs(limit, offset);
  }

  public countAuditLogs() {
    return this.transferRepo.countAuditLogs();
  }

  // ==================== PERFIS ISOLADOS (HERMES / OPENCLAW) ====================

  public listWorkspaces() {
    return this.workspaceMcpRepo.listWorkspaces();
  }

  public getActiveWorkspace() {
    return this.workspaceMcpRepo.getActiveWorkspace();
  }

  public getWorkspaceStore(slug: string) {
    return this.workspaceMcpRepo.getWorkspaceStore(slug);
  }

  public getActiveWorkspaceStore() {
    return this.workspaceMcpRepo.getActiveWorkspaceStore();
  }

  public createWorkspace(input: Parameters<WorkspaceMcpRepository["createWorkspace"]>[0]) {
    return this.workspaceMcpRepo.createWorkspace(input);
  }

  public activateWorkspace(slug: string) {
    return this.workspaceMcpRepo.activateWorkspace(slug);
  }

  // ==================== FILAS SERIAIS POR SESSÃO ====================

  public recordLaneJob(job: Parameters<WorkspaceMcpRepository["recordLaneJob"]>[0]) {
    this.workspaceMcpRepo.recordLaneJob(job);
  }

  public listLaneJobs(limit?: number) {
    return this.workspaceMcpRepo.listLaneJobs(limit);
  }

  // ==================== GATEWAY MCP NATIVO ====================

  public listMcpServers() {
    return this.workspaceMcpRepo.listMcpServers();
  }

  public addMcpServer(input: Parameters<WorkspaceMcpRepository["addMcpServer"]>[0]) {
    return this.workspaceMcpRepo.addMcpServer(input);
  }

  public toggleMcpServerApproval(id: string, isApproved: boolean) {
    return this.workspaceMcpRepo.toggleMcpServerApproval(id, isApproved);
  }

  public updateMcpServerDiscovery(
    ...args: Parameters<WorkspaceMcpRepository["updateMcpServerDiscovery"]>
  ) {
    return this.workspaceMcpRepo.updateMcpServerDiscovery(...args);
  }

  public deleteMcpServer(id: string) {
    this.workspaceMcpRepo.deleteMcpServer(id);
  }

  public recordMcpToolLog(entry: Parameters<WorkspaceMcpRepository["recordMcpToolLog"]>[0]) {
    return this.workspaceMcpRepo.recordMcpToolLog(entry);
  }

  public listMcpToolLogs(limit?: number) {
    return this.workspaceMcpRepo.listMcpToolLogs(limit);
  }

  // ==================== COFRE CRIPTOGRAFADO DE CHAVES DE PROVEDORES (SESSÃO) ====================
  public listProviderVaultKeys(ownerUserId: string) {
    return this.vaultRepo.listProviderVaultKeys(ownerUserId);
  }

  public upsertProviderVaultKey(input: Parameters<VaultRepository['upsertProviderVaultKey']>[0]) {
    return this.vaultRepo.upsertProviderVaultKey(input);
  }

  public getEncryptedProviderVaultRecord(ownerUserId: string, keyIdOrProvider: string) {
    return this.vaultRepo.getEncryptedProviderVaultRecord(ownerUserId, keyIdOrProvider);
  }

  public listAllEncryptedProviderVaultRecords(ownerUserId: string) {
    return this.vaultRepo.listAllEncryptedProviderVaultRecords(ownerUserId);
  }

  public getDefaultEncryptedProviderVaultRecord(ownerUserId: string) {
    return this.vaultRepo.getDefaultEncryptedProviderVaultRecord(ownerUserId);
  }

  public recordProviderVaultTestResult(
    ownerUserId: string,
    keyId: string,
    status: 'ok' | 'error',
    message: string,
    latencyMs?: number | null,
    statusCode?: number | null,
    detectedModels?: string[]
  ): void {
    this.vaultRepo.recordProviderVaultTestResult(
      ownerUserId,
      keyId,
      status,
      message,
      latencyMs,
      statusCode,
      detectedModels
    );
  }

  public setDefaultProviderVaultKey(ownerUserId: string, keyIdOrProvider: string): boolean {
    return this.vaultRepo.setDefaultProviderVaultKey(ownerUserId, keyIdOrProvider);
  }

  public clearDefaultProviderVaultKey(ownerUserId: string): void {
    this.vaultRepo.clearDefaultProviderVaultKey(ownerUserId);
  }

  public deleteProviderVaultKey(ownerUserId: string, keyIdOrProvider: string): boolean {
    return this.vaultRepo.deleteProviderVaultKey(ownerUserId, keyIdOrProvider);
  }

  // ==================== PACOTES MODULARES (MODULE PACK ENGINE) ====================

  public listInstalledPacks(ownerUserId: string) {
    return this.packsRepo.listInstalledPacks(ownerUserId);
  }

  public installPackRecord(ownerUserId: string, packId: string, version = '1.0.0') {
    return this.packsRepo.installPackRecord(ownerUserId, packId, version);
  }

  public uninstallPackRecord(ownerUserId: string, packId: string): boolean {
    return this.packsRepo.uninstallPackRecord(ownerUserId, packId);
  }

  public listCustomPacks(): ModulePackDefinition[] {
    return this.packsRepo.listCustomPacks();
  }

  public upsertCustomPack(createdBy: string, input: CustomPackDraftInput): ModulePackDefinition {
    return this.packsRepo.upsertCustomPack(createdBy, input);
  }

  public deleteCustomPack(actor: string, packId: string): boolean {
    return this.packsRepo.deleteCustomPack(actor, packId);
  }

  public upsertKnowledgeDocumentRecord(input: {
    name: string;
    category: string;
    content: string;
    fileType?: string;
  }): void {
    this.packsRepo.upsertKnowledgeDocumentRecord(input);
  }

  // ==================== NÚCLEOS INDIVIDUAIS DE AGENTES (AGENT CORE SCHEMA) ====================

  public listAgentCores(ownerUserId: string): AgentCoreConfig[] {
    return this.agentsRepo.listAgentCores(ownerUserId);
  }

  public getAgentCore(ownerUserId: string, agentRole: string, seedMeta?: AgentCoreSeedMeta): AgentCoreConfig {
    return this.agentsRepo.getAgentCore(ownerUserId, agentRole, seedMeta);
  }

  public upsertAgentCore(
    ownerUserId: string,
    agentRole: string,
    patch: AgentCorePatch,
    seedMeta?: AgentCoreSeedMeta,
    options?: { markCustomized?: boolean }
  ): AgentCoreConfig {
    return this.agentsRepo.upsertAgentCore(ownerUserId, agentRole, patch, seedMeta, options);
  }

  public deleteAgentCore(ownerUserId: string, agentRole: string): boolean {
    return this.agentsRepo.deleteAgentCore(ownerUserId, agentRole);
  }

  // ==================== REFERÊNCIAS E PACOTES DE AGENTE ====================

  public listAgentReferences(ownerUserId: string, agentRole: string): AgentReferenceRecord[] {
    return this.agentPackagesRepo.listReferences(ownerUserId, agentRole);
  }

  public getAgentReference(
    ownerUserId: string,
    agentRole: string,
    referencePath: string
  ): AgentReferenceRecord | null {
    return this.agentPackagesRepo.getReference(ownerUserId, agentRole, referencePath);
  }

  public upsertAgentReference(
    ownerUserId: string,
    agentRole: string,
    input: AgentReferenceInput
  ): AgentReferenceRecord {
    return this.agentPackagesRepo.upsertReference(ownerUserId, agentRole, input);
  }

  public deleteAgentReference(
    ownerUserId: string,
    agentRole: string,
    referencePath: string
  ): boolean {
    return this.agentPackagesRepo.deleteReference(ownerUserId, agentRole, referencePath);
  }

  public countAgentReferences(ownerUserId: string, agentRole: string): number {
    return this.agentPackagesRepo.countReferences(ownerUserId, agentRole);
  }

  public markAgentPackageCustomized(ownerUserId: string, agentRole: string, at?: string): boolean {
    return this.agentsRepo.markPackageCustomized(ownerUserId, agentRole, at);
  }

  public clearAgentPackageCustomized(ownerUserId: string, agentRole: string): boolean {
    return this.agentsRepo.clearPackageCustomized(ownerUserId, agentRole);
  }

  /** Semeia SOUL/MEMORY/SKILL/referências a partir dos blueprints compilados. */
  public seedAgentPackagesForOwner(ownerUserId: string): SeedAgentPackagesResult {
    const references: AgentPackageSeedReferencesRepo = this.agentPackagesRepo;
    return seedAgentPackagesForOwner(ownerUserId, {
      store: {
        listAgentCores: (owner) => this.listAgentCores(owner),
        upsertAgentCore: (owner, role, patch, seedMeta, options) =>
          this.upsertAgentCore(owner, role, patch, seedMeta, options),
        markCustomized: (owner, role, at) => {
          this.markAgentPackageCustomized(owner, role, at);
        },
      },
      references,
    });
  }

  // ==================== PERSISTÊNCIA OPERACIONAL UNIFICADA (SQLITE WAL) ====================

  public saveStateNamespace(namespace: string, payload: unknown): void {
    this.maintenanceRepo.saveStateNamespace(namespace, payload);
  }

  public loadStateNamespace<T>(namespace: string): T | null {
    return this.maintenanceRepo.loadStateNamespace<T>(namespace);
  }

  public upsertTaskRecord(task: Record<string, unknown>): void {
    this.chatRepo.upsertTaskRecord(task);
  }

  public listTaskRecords(limit = 200): Record<string, unknown>[] {
    return this.chatRepo.listTaskRecords(limit);
  }

  public deleteTaskRecord(taskId: string): boolean {
    return this.chatRepo.deleteTaskRecord(taskId);
  }

  public purgeOldTaskRecords(daysRetention: number): number {
    return this.chatRepo.purgeOldTaskRecords(daysRetention);
  }

  public upsertChatSessionRecord(session: Parameters<ChatRepository['upsertChatSessionRecord']>[0]): void {
    this.chatRepo.upsertChatSessionRecord(session);
  }

  public appendChatMessageRecord(msg: Parameters<ChatRepository['appendChatMessageRecord']>[0]) {
    return this.chatRepo.appendChatMessageRecord(msg);
  }

  public listChatSessionsRelational(limit = 100) {
    return this.chatRepo.listChatSessionsRelational(limit);
  }

  public listChatSessionsForUser(
    ownerUserId: string,
    options?: Parameters<ChatRepository['listChatSessionsForUser']>[1]
  ) {
    return this.chatRepo.listChatSessionsForUser(ownerUserId, options);
  }

  public getChatSessionForUser(sessionId: string, ownerUserId: string) {
    return this.chatRepo.getChatSessionForUser(sessionId, ownerUserId);
  }

  public patchChatSessionForUser(
    sessionId: string,
    ownerUserId: string,
    patch: Parameters<ChatRepository['patchChatSessionForUser']>[2]
  ) {
    return this.chatRepo.patchChatSessionForUser(sessionId, ownerUserId, patch);
  }

  public deleteChatSessionForUser(sessionId: string, ownerUserId: string): boolean {
    return this.chatRepo.deleteChatSessionForUser(sessionId, ownerUserId);
  }

  public searchChatForUser(ownerUserId: string, query: string, limit = 30) {
    return this.chatRepo.searchChatForUser(ownerUserId, query, limit);
  }

  public switchMessageBranchForUser(sessionId: string, ownerUserId: string, targetMessageId: string): boolean {
    return this.chatRepo.switchMessageBranchForUser(sessionId, ownerUserId, targetMessageId);
  }

  public forkChatSessionForUser(
    sourceSessionId: string,
    ownerUserId: string,
    upToMessageId?: string | null,
    newTitle?: string
  ) {
    return this.chatRepo.forkChatSessionForUser(sourceSessionId, ownerUserId, upToMessageId, newTitle);
  }

  public getChatSessionMessagesRelational(sessionId: string, limit = 250) {
    return this.chatRepo.getChatSessionMessagesRelational(sessionId, limit);
  }

  public deleteChatSessionRecord(sessionId: string): boolean {
    return this.chatRepo.deleteChatSessionRecord(sessionId);
  }

  public migrateLegacyChatSessionsSnapshotIfNeeded(): number {
    return this.chatRepo.migrateLegacyChatSessionsSnapshotIfNeeded((ns) => this.loadStateNamespace(ns));
  }

  public appendCodingMessage(input: Parameters<ChatRepository['appendCodingMessage']>[0]) {
    return this.chatRepo.appendCodingMessage(input);
  }

  public listCodingMessages(sessionId: string) {
    return this.chatRepo.listCodingMessages(sessionId);
  }

  public clearCodingMessages(sessionId: string): number {
    return this.chatRepo.clearCodingMessages(sessionId);
  }

  public appendAgentHistoryMessage(
    agentRole: string,
    sessionId: string,
    role: 'user' | 'assistant' | 'tool',
    content: string
  ) {
    return this.chatRepo.appendAgentHistoryMessage(agentRole, sessionId, role, content);
  }

  public listAgentHistoryMessages(agentRole: string, sessionId = 'default') {
    return this.chatRepo.listAgentHistoryMessages(agentRole, sessionId);
  }

  // ==================== AUTH USERS & SESSIONS (SQLite persistente) ====================

  public upsertAuthUser(user: AuthUserRow): void {
    this.authRepo.upsertAuthUser(user);
  }

  public getAuthUser(username: string): AuthUserRow | null {
    return this.authRepo.getAuthUser(username);
  }

  public getAuthUserCredentials(username: string): AuthUserRow | null {
    return this.authRepo.getAuthUserCredentials(username);
  }

  public listAuthUsers(): AuthUserRow[] {
    return this.authRepo.listAuthUsers();
  }

  public deleteAuthUser(username: string): void {
    this.authRepo.deleteAuthUser(username);
  }

  public upsertAuthSession(session: AuthSessionRow): void {
    this.authRepo.upsertAuthSession(session);
  }

  public getAuthSession(sessionId: string): AuthSessionRow | null {
    return this.authRepo.getAuthSession(sessionId);
  }

  public deleteAuthSession(sessionId: string): void {
    this.authRepo.deleteAuthSession(sessionId);
  }

  public deleteAuthSessionsByUser(username: string, exceptSessionId?: string): void {
    this.authRepo.deleteAuthSessionsByUser(username, exceptSessionId);
  }

  public listActiveAuthSessions(): AuthSessionRow[] {
    return this.authRepo.listActiveAuthSessions();
  }

  public purgeExpiredAuthSessions(): number {
    return this.authRepo.purgeExpiredAuthSessions();
  }

  // ==================== EXECUÇÃO DURÁVEL DE AGENTES (delegado para DurableRunsRepository) ====================

  public createAgentRun(input: Parameters<DurableRunsRepository["createAgentRun"]>[0]): AgentRunModel {
    return this.durableRunsRepo.createAgentRun(input);
  }
  public updateAgentRun(runId: string, patch: Parameters<DurableRunsRepository["updateAgentRun"]>[1]): AgentRunModel | null {
    return this.durableRunsRepo.updateAgentRun(runId, patch);
  }
  public getAgentRun(runId: string, userId?: string): AgentRunModel | null {
    return this.durableRunsRepo.getAgentRun(runId, userId);
  }
  public listAgentRuns(options: Parameters<DurableRunsRepository["listAgentRuns"]>[0] = {}): AgentRunModel[] {
    return this.durableRunsRepo.listAgentRuns(options);
  }
  public recoverInterruptedAgentRuns(): number {
    return this.durableRunsRepo.recoverInterruptedAgentRuns();
  }
  public countRecoverableAgentRuns(userId?: string): number {
    return this.durableRunsRepo.countRecoverableAgentRuns(userId);
  }
  public appendAgentRunStep(input: Parameters<DurableRunsRepository["appendAgentRunStep"]>[0]): AgentRunStepModel {
    return this.durableRunsRepo.appendAgentRunStep(input);
  }
  public updateAgentRunStep(stepId: string, patch: Parameters<DurableRunsRepository["updateAgentRunStep"]>[1]): void {
    return this.durableRunsRepo.updateAgentRunStep(stepId, patch);
  }
  public listAgentRunSteps(runId: string): AgentRunStepModel[] {
    return this.durableRunsRepo.listAgentRunSteps(runId);
  }
  public recordRunArtifact(input: Parameters<DurableRunsRepository["recordRunArtifact"]>[0]): RunArtifactModel {
    return this.durableRunsRepo.recordRunArtifact(input);
  }
  public listRunArtifacts(runId: string, userId?: string): RunArtifactModel[] {
    return this.durableRunsRepo.listRunArtifacts(runId, userId);
  }
  public recordSandboxSession(input: Parameters<DurableRunsRepository["recordSandboxSession"]>[0]): SandboxSessionModel {
    return this.durableRunsRepo.recordSandboxSession(input);
  }
  public listSandboxSessions(userId?: string, limit = 30): SandboxSessionModel[] {
    return this.durableRunsRepo.listSandboxSessions(userId, limit);
  }
  public upsertScheduledJob(input: Parameters<DurableRunsRepository["upsertScheduledJob"]>[0]): ScheduledJobModel {
    return this.durableRunsRepo.upsertScheduledJob(input);
  }
  public listScheduledJobs(userId?: string): ScheduledJobModel[] {
    return this.durableRunsRepo.listScheduledJobs(userId);
  }
  public deleteScheduledJob(id: string, userId?: string): boolean {
    return this.durableRunsRepo.deleteScheduledJob(id, userId);
  }
  public markScheduledJobExecuted(id: string, status: string, nextRunAt: string | null): void {
    return this.durableRunsRepo.markScheduledJobExecuted(id, status, nextRunAt);
  }
  public upsertChannelBinding(input: Parameters<DurableRunsRepository["upsertChannelBinding"]>[0]): ChannelBindingModel {
    return this.durableRunsRepo.upsertChannelBinding(input);
  }
  public listChannelBindings(userId?: string): ChannelBindingModel[] {
    return this.durableRunsRepo.listChannelBindings(userId);
  }
  public findChannelBinding(provider: ChannelProvider, externalChatId: string): ChannelBindingModel | null {
    return this.durableRunsRepo.findChannelBinding(provider, externalChatId);
  }
  public deleteChannelBinding(id: string, userId?: string): boolean {
    return this.durableRunsRepo.deleteChannelBinding(id, userId);
  }
  public touchChannelBindingActivity(id: string): void {
    return this.durableRunsRepo.touchChannelBindingActivity(id);
  }

}

/**
 * Repositório SQLite para sessões de chat, mensagens, tarefas, coding e histórico de agentes.
 */
import type { DatabaseSync } from 'node:sqlite';
import { createStatementCache, type CachedStatement } from './statementCache.ts';
import { redactSecrets } from '../../security/redaction.ts';
import { normalizeAgentRoleSlug } from '../../../frontend-antigo/services/agents/agentCoreEngine.ts';
import { LEGACY_OWNER_USER_ID, normalizeOwnerUserId } from '../../agents/agentOwnerScope.ts';
import { nowIso, safeJsonParse } from './repoUtils.ts';

export class ChatRepository {
  private readonly db: DatabaseSync;
  private readonly stmt: (sql: string) => CachedStatement;
  private readonly isClosed: () => boolean;

  constructor(db: DatabaseSync, isClosed: () => boolean) {
    this.db = db;
    this.stmt = createStatementCache(db);
    this.isClosed = isClosed;
  }

  public upsertTaskRecord(task: Record<string, unknown>): void {
    if (this.isClosed()) return;
    const taskId = String(task.task_id || task.id || `tsk_${Date.now()}`).slice(0, 128);
    const sessionId = task.session_id ? String(task.session_id).slice(0, 128) : null;
    const userPrompt = redactSecrets(String(task.user_prompt || task.prompt || '')).slice(0, 4000);
    const status = String(task.status || (task.is_completed ? 'completed' : 'running')).slice(0, 32);
    const createdAt = String(task.created_at || nowIso());
    this.stmt(
        `INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           session_id = excluded.session_id,
           user_prompt = excluded.user_prompt,
           status = excluded.status,
           payload_json = excluded.payload_json`
      )
      .run(taskId, sessionId, userPrompt, status, redactSecrets(JSON.stringify(task)), createdAt);
  }

  public listTaskRecords(limit = 200): Record<string, unknown>[] {
    if (this.isClosed()) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.stmt('SELECT payload_json FROM app_tasks ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<{ payload_json: string }>;
    return rows
      .map((r) => safeJsonParse<Record<string, unknown> | null>(r.payload_json, null))
      .filter((item): item is Record<string, unknown> => Boolean(item));
  }

  public deleteTaskRecord(taskId: string): boolean {
    if (this.isClosed()) return false;
    const res = this.stmt('DELETE FROM app_tasks WHERE task_id = ?').run(String(taskId));
    return Number(res.changes || 0) > 0;
  }

  public purgeOldTaskRecords(daysRetention: number): number {
    if (this.isClosed()) return 0;
    const safeDays = Math.max(0, Math.min(3650, Number.isFinite(daysRetention) ? daysRetention : 30));
    const cutoffIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
    const res = this.stmt('DELETE FROM app_tasks WHERE created_at <= ?')
      .run(cutoffIso);
    return Number(res.changes || 0);
  }

  public upsertChatSessionRecord(session: {
    id: string;
    user_id?: string;
    title: string;
    mode?: string;
    pinned?: boolean | number;
    folder_id?: string | null;
    project_id?: string | null;
    settings?: Record<string, unknown>;
    created_at?: string;
    updated_at?: string;
  }): void {
    if (this.isClosed()) return;
    const id = String(session.id || '').slice(0, 128);
    if (!id) return;
    const now = nowIso();
    const userId = String(session.user_id || 'admin').slice(0, 64);
    const existing = this.stmt(
      'SELECT user_id, pinned, folder_id, project_id, settings_json FROM chat_sessions WHERE id = ?'
    ).get(id) as
      | { user_id: string; pinned: number; folder_id: string | null; project_id: string | null; settings_json: string }
      | undefined;

    // Nunca sobrescreve sessão pertencente a outro usuário
    if (existing && existing.user_id !== userId) return;

    const pinned =
      session.pinned !== undefined ? (session.pinned ? 1 : 0) : existing ? Number(existing.pinned || 0) : 0;
    const folderId =
      session.folder_id !== undefined ? (session.folder_id ? String(session.folder_id).slice(0, 128) : null) : (existing?.folder_id ?? null);
    const projectId =
      session.project_id !== undefined ? (session.project_id ? String(session.project_id).slice(0, 128) : null) : (existing?.project_id ?? null);
    const settingsJson =
      session.settings !== undefined
        ? JSON.stringify(session.settings || {})
        : existing?.settings_json || '{}';

    this.stmt(
        `INSERT INTO chat_sessions (id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           mode = excluded.mode,
           pinned = excluded.pinned,
           folder_id = excluded.folder_id,
           project_id = excluded.project_id,
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        userId,
        String(session.title || 'Conversa').slice(0, 200),
        String(session.mode || 'standard').slice(0, 32),
        pinned,
        folderId,
        projectId,
        settingsJson,
        String(session.created_at || now),
        String(session.updated_at || now)
      );
  }

  public appendChatMessageRecord(msg: {
    id: string;
    session_id: string;
    user_id?: string;
    role: string;
    content: string;
    agent_role?: string | null;
    parent_message_id?: string | null;
    branch_index?: number;
    is_active_branch?: boolean | number;
    attachments?: unknown[];
    telemetry?: Record<string, unknown> | null;
    citations?: unknown[];
    created_at?: string;
  }): { id: string; branch_index: number } | null {
    if (this.isClosed()) return null;
    const sid = String(msg.session_id || '').slice(0, 128);
    if (!sid) return null;
    const now = nowIso();
    const owner = String(msg.user_id || LEGACY_OWNER_USER_ID).slice(0, 64);
    const existingSession = this.stmt('SELECT user_id FROM chat_sessions WHERE id = ?').get(sid) as
      | { user_id: string }
      | undefined;
    if (existingSession && normalizeOwnerUserId(existingSession.user_id) !== normalizeOwnerUserId(owner)) {
      // Isolamento: nunca anexa mensagem à sessão de outro dono.
      return null;
    }

    this.stmt(
        `INSERT OR IGNORE INTO chat_sessions (id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at)
         VALUES (?, ?, 'Conversa', 'standard', 0, NULL, NULL, '{}', ?, ?)`
      )
      .run(sid, owner, now, now);

    const parentId = msg.parent_message_id ? String(msg.parent_message_id).slice(0, 128) : null;
    let branchIndex = typeof msg.branch_index === 'number' ? Math.max(0, Math.floor(msg.branch_index)) : 0;

    if (parentId !== null && msg.branch_index === undefined) {
      const siblingRow = this.stmt(
        `SELECT COUNT(*) AS cnt FROM chat_messages WHERE session_id = ? AND parent_message_id = ? AND role = ?`
      ).get(sid, parentId, String(msg.role || 'user').slice(0, 32)) as { cnt: number } | undefined;
      branchIndex = Number(siblingRow?.cnt || 0);
    }

    const isActive = msg.is_active_branch === undefined ? 1 : msg.is_active_branch ? 1 : 0;
    if (isActive && parentId !== null) {
      // Desativa ramos irmãos anteriores ao criar um novo ramo ativo sob o mesmo parent
      this.stmt(
        `UPDATE chat_messages SET is_active_branch = 0
         WHERE session_id = ? AND parent_message_id = ? AND role = ?`
      ).run(sid, parentId, String(msg.role || 'user').slice(0, 32));
    }

    const msgId = String(msg.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).slice(0, 128);
    this.stmt(
        `INSERT INTO chat_messages
          (id, session_id, role, content, agent_role, parent_message_id, branch_index, is_active_branch, attachments_json, telemetry_json, citations_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .run(
        msgId,
        sid,
        String(msg.role || 'user').slice(0, 32),
        redactSecrets(String(msg.content || '')),
        msg.agent_role ? String(msg.agent_role).slice(0, 64) : null,
        parentId,
        branchIndex,
        isActive,
        JSON.stringify(Array.isArray(msg.attachments) ? msg.attachments : []),
        msg.telemetry ? JSON.stringify(msg.telemetry) : null,
        JSON.stringify(Array.isArray(msg.citations) ? msg.citations : []),
        String(msg.created_at || now)
      );

    return { id: msgId, branch_index: branchIndex };
  }

  public listChatSessionsRelational(limit = 100): Array<{
    id: string;
    user_id: string;
    title: string;
    mode: string;
    pinned: boolean;
    folder_id: string | null;
    project_id: string | null;
    settings: Record<string, unknown>;
    created_at: string;
    updated_at: string;
  }> {
    if (this.isClosed()) return [];
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const rows = this.stmt(
      `SELECT id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at
       FROM chat_sessions
       ORDER BY pinned DESC, updated_at DESC
       LIMIT ?`
    ).all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      user_id: String(r.user_id),
      title: String(r.title),
      mode: String(r.mode || 'standard'),
      pinned: Boolean(r.pinned),
      folder_id: r.folder_id ? String(r.folder_id) : null,
      project_id: r.project_id ? String(r.project_id) : null,
      settings: safeJsonParse<Record<string, unknown>>(String(r.settings_json || '{}'), {}),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    }));
  }

  public listChatSessionsForUser(
    ownerUserId: string,
    options: { limit?: number; folder_id?: string | null; project_id?: string | null; pinned_only?: boolean } = {}
  ): Array<{
    session_id: string;
    user_id: string;
    title: string;
    mode: string;
    pinned: boolean;
    folder_id: string | null;
    studio_project_id: string | null;
    settings: Record<string, unknown>;
    message_count: number;
    last_message_preview: string;
    created_at: string;
    last_activity: string;
  }> {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const safeLimit = Math.max(1, Math.min(300, Math.floor(options.limit || 120)));
    const clauses = ['s.user_id = ?'];
    const params: Array<string | number> = [owner];

    if (options.folder_id) {
      clauses.push('s.folder_id = ?');
      params.push(String(options.folder_id));
    }
    if (options.project_id) {
      clauses.push('s.project_id = ?');
      params.push(String(options.project_id));
    }
    if (options.pinned_only) {
      clauses.push('s.pinned = 1');
    }
    params.push(safeLimit);

    const rows = this.stmt(
      `SELECT s.id, s.user_id, s.title, s.mode, s.pinned, s.folder_id, s.project_id, s.settings_json, s.created_at, s.updated_at,
        (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.is_active_branch = 1) AS message_count,
        (SELECT m2.content FROM chat_messages m2 WHERE m2.session_id = s.id AND m2.is_active_branch = 1 ORDER BY m2.created_at DESC LIMIT 1) AS last_content
       FROM chat_sessions s
       WHERE ${clauses.join(' AND ')}
       ORDER BY s.pinned DESC, s.updated_at DESC
       LIMIT ?`
    ).all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      session_id: String(r.id),
      user_id: String(r.user_id),
      title: String(r.title),
      mode: String(r.mode || 'standard'),
      pinned: Boolean(r.pinned),
      folder_id: r.folder_id ? String(r.folder_id) : null,
      studio_project_id: r.project_id ? String(r.project_id) : null,
      settings: safeJsonParse<Record<string, unknown>>(String(r.settings_json || '{}'), {}),
      message_count: Number(r.message_count || 0),
      last_message_preview: String(r.last_content || '').slice(0, 140),
      created_at: String(r.created_at),
      last_activity: String(r.updated_at),
    }));
  }

  public getChatSessionForUser(
    sessionId: string,
    ownerUserId: string
  ): {
    session_id: string;
    user_id: string;
    title: string;
    mode: string;
    pinned: boolean;
    folder_id: string | null;
    studio_project_id: string | null;
    settings: Record<string, unknown>;
    created_at: string;
    last_activity: string;
    messages: Array<{
      id: string;
      session_id: string;
      role: string;
      content: string;
      agent_role: string | null;
      parent_message_id: string | null;
      branch_index: number;
      branch_count: number;
      sibling_ids: string[];
      is_active_branch: boolean;
      attachments: unknown[];
      telemetry: Record<string, unknown> | null;
      citations: unknown[];
      created_at: string;
    }>;
  } | null {
    if (this.isClosed()) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const row = this.stmt(
      `SELECT id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at
       FROM chat_sessions
       WHERE id = ? AND user_id = ?`
    ).get(String(sessionId), owner) as Record<string, unknown> | undefined;
    if (!row) return null;

    const messages = this.getActiveBranchMessages(String(row.id));
    return {
      session_id: String(row.id),
      user_id: String(row.user_id),
      title: String(row.title),
      mode: String(row.mode || 'standard'),
      pinned: Boolean(row.pinned),
      folder_id: row.folder_id ? String(row.folder_id) : null,
      studio_project_id: row.project_id ? String(row.project_id) : null,
      settings: safeJsonParse<Record<string, unknown>>(String(row.settings_json || '{}'), {}),
      created_at: String(row.created_at),
      last_activity: String(row.updated_at),
      messages,
    };
  }

  public patchChatSessionForUser(
    sessionId: string,
    ownerUserId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      folder_id?: string | null;
      studio_project_id?: string | null;
      settings?: Record<string, unknown>;
    }
  ): {
    session_id: string;
    title: string;
    pinned: boolean;
    folder_id: string | null;
    studio_project_id: string | null;
    settings: Record<string, unknown>;
    last_activity: string;
  } | null {
    if (this.isClosed()) return null;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const row = this.stmt(
      'SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?'
    ).get(String(sessionId), owner) as Record<string, unknown> | undefined;
    if (!row) return null;

    const title =
      patch.title !== undefined ? String(patch.title).trim().slice(0, 200) || String(row.title) : String(row.title);
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(row.pinned || 0);
    const folderId =
      patch.folder_id !== undefined
        ? patch.folder_id
          ? String(patch.folder_id).slice(0, 128)
          : null
        : (row.folder_id ? String(row.folder_id) : null);
    const projectId =
      patch.studio_project_id !== undefined
        ? patch.studio_project_id
          ? String(patch.studio_project_id).slice(0, 128)
          : null
        : (row.project_id ? String(row.project_id) : null);
    const prevSettings = safeJsonParse<Record<string, unknown>>(String(row.settings_json || '{}'), {});
    const settings = patch.settings !== undefined ? { ...prevSettings, ...patch.settings } : prevSettings;
    const now = nowIso();

    this.stmt(
      `UPDATE chat_sessions
       SET title = ?, pinned = ?, folder_id = ?, project_id = ?, settings_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(title, pinned, folderId, projectId, JSON.stringify(settings), now, String(sessionId), owner);

    return {
      session_id: String(row.id),
      title,
      pinned: Boolean(pinned),
      folder_id: folderId,
      studio_project_id: projectId,
      settings,
      last_activity: now,
    };
  }

  public deleteChatSessionForUser(sessionId: string, ownerUserId: string): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const res = this.stmt('DELETE FROM chat_sessions WHERE id = ? AND user_id = ?').run(
      String(sessionId),
      owner
    );
    return Number(res.changes || 0) > 0;
  }

  public searchChatForUser(
    ownerUserId: string,
    query: string,
    limit = 30
  ): Array<{ session_id: string; title: string; role: string; snippet: string; created_at: string }> {
    if (this.isClosed()) return [];
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return [];
    const safeLimit = Math.max(1, Math.min(80, Math.floor(limit)));
    const ftsTokens = needle
      .split(/\s+/)
      .map((t) => `"${t.replace(/"/g, '""')}"`)
      .filter((t) => t.length > 2);
    const ftsQuery = ftsTokens.join(' AND ');
    const likePattern = `%${needle}%`;

    let rows: Array<Record<string, unknown>> = [];
    if (ftsQuery) {
      try {
        rows = this.stmt(
          `SELECT m.session_id, s.title, m.role, m.content, m.created_at
           FROM chat_messages_fts f
           INNER JOIN chat_messages m ON m.rowid = f.rowid
           INNER JOIN chat_sessions s ON s.id = m.session_id
           WHERE s.user_id = ? AND m.is_active_branch = 1
             AND chat_messages_fts MATCH ?
           ORDER BY m.created_at DESC
           LIMIT ?`
        ).all(owner, ftsQuery, safeLimit) as Array<Record<string, unknown>>;
      } catch {
        rows = [];
      }
    }

    if (rows.length === 0) {
      rows = this.stmt(
        `SELECT m.session_id, s.title, m.role, m.content, m.created_at
         FROM chat_messages m
         INNER JOIN chat_sessions s ON s.id = m.session_id
         WHERE s.user_id = ? AND m.is_active_branch = 1
           AND (LOWER(m.content) LIKE ? OR LOWER(s.title) LIKE ?)
         ORDER BY m.created_at DESC
         LIMIT ?`
      ).all(owner, likePattern, likePattern, safeLimit) as Array<Record<string, unknown>>;
    }

    // Sessões que casam apenas pelo título não têm mensagem para o INNER JOIN acima;
    // complementa os resultados para que a busca encontre a conversa mesmo vazia.
    if (rows.length < safeLimit) {
      const existing = new Set(rows.map((r) => String(r.session_id)));
      try {
        const titleRows = this.stmt(
          `SELECT id AS session_id, title, created_at
           FROM chat_sessions
           WHERE user_id = ? AND LOWER(title) LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`
        ).all(owner, likePattern, safeLimit - rows.length) as Array<Record<string, unknown>>;
        for (const titleRow of titleRows) {
          const sessionId = String(titleRow.session_id);
          if (existing.has(sessionId)) continue;
          existing.add(sessionId);
          rows.push({ ...titleRow, role: 'system', content: '' });
        }
      } catch {
        // A busca por título é complementar; uma falha aqui não invalida os resultados por conteúdo.
      }
    }

    return rows.map((r) => {
      const content = String(r.content || '');
      const idx = content.toLowerCase().indexOf(needle);
      const start = Math.max(0, idx - 60);
      const snippet = idx >= 0 ? content.slice(start, start + 180) : content.slice(0, 180);
      return {
        session_id: String(r.session_id),
        title: String(r.title || 'Conversa'),
        role: String(r.role || 'assistant'),
        snippet,
        created_at: String(r.created_at),
      };
    });
  }

  public getActiveBranchMessages(sessionId: string, limit = 300) {
    if (this.isClosed()) return [];
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const allRows = this.stmt(
      `SELECT id, session_id, role, content, agent_role, parent_message_id, branch_index, is_active_branch,
              attachments_json, telemetry_json, citations_json, created_at
       FROM chat_messages
       WHERE session_id = ?
       ORDER BY created_at ASC, rowid ASC
       LIMIT ?`
    ).all(String(sessionId), safeLimit) as Array<Record<string, unknown>>;

    // Agrupa irmãos por (parent_message_id, role) para calcular branch_count e sibling_ids
    const siblingMap = new Map<string, string[]>();
    for (const r of allRows) {
      if (r.parent_message_id) {
        const key = `${String(r.parent_message_id)}::${String(r.role)}`;
        const arr = siblingMap.get(key) || [];
        arr.push(String(r.id));
        siblingMap.set(key, arr);
      }
    }

    return allRows
      .filter((r) => Number(r.is_active_branch ?? 1) === 1)
      .map((r) => {
        const parentId = r.parent_message_id ? String(r.parent_message_id) : null;
        const siblings = parentId ? siblingMap.get(`${parentId}::${String(r.role)}`) || [String(r.id)] : [String(r.id)];
        const siblingIndex = Math.max(0, siblings.indexOf(String(r.id)));
        return {
          id: String(r.id),
          session_id: String(r.session_id),
          role: String(r.role),
          content: String(r.content),
          agent_role: r.agent_role ? String(r.agent_role) : null,
          parent_message_id: parentId,
          branch_index: siblingIndex,
          branch_count: siblings.length,
          sibling_ids: siblings,
          is_active_branch: true,
          attachments: safeJsonParse<unknown[]>(String(r.attachments_json || '[]'), []),
          telemetry: r.telemetry_json ? safeJsonParse<Record<string, unknown> | null>(String(r.telemetry_json), null) : null,
          citations: safeJsonParse<unknown[]>(String(r.citations_json || '[]'), []),
          created_at: String(r.created_at),
        };
      });
  }

  public switchMessageBranchForUser(
    sessionId: string,
    ownerUserId: string,
    targetMessageId: string
  ): boolean {
    if (this.isClosed()) return false;
    const owner = String(ownerUserId || 'admin').slice(0, 64);
    const owns = this.stmt('SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?').get(
      String(sessionId),
      owner
    );
    if (!owns) return false;

    const target = this.stmt(
      'SELECT id, role, parent_message_id FROM chat_messages WHERE id = ? AND session_id = ?'
    ).get(String(targetMessageId), String(sessionId)) as
      | { id: string; role: string; parent_message_id: string | null }
      | undefined;
    if (!target || !target.parent_message_id) return false;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.stmt(
        'UPDATE chat_messages SET is_active_branch = 0 WHERE session_id = ? AND parent_message_id = ? AND role = ?'
      ).run(String(sessionId), target.parent_message_id, target.role);
      this.stmt(
        'UPDATE chat_messages SET is_active_branch = 1 WHERE id = ? AND session_id = ?'
      ).run(target.id, String(sessionId));
      this.db.exec('COMMIT');
      return true;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      throw err;
    }
  }

  public forkChatSessionForUser(
    sourceSessionId: string,
    ownerUserId: string,
    upToMessageId?: string | null,
    newTitle?: string
  ): { session_id: string; title: string; copied_messages: number } | null {
    if (this.isClosed()) return null;
    const source = this.getChatSessionForUser(sourceSessionId, ownerUserId);
    if (!source) return null;

    const newSessionId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const title = String(newTitle || `${source.title} (Ramificação)`).slice(0, 200);
    const now = nowIso();

    let messagesToCopy = source.messages;
    if (upToMessageId) {
      const idx = source.messages.findIndex((m) => m.id === upToMessageId);
      if (idx >= 0) {
        messagesToCopy = source.messages.slice(0, idx + 1);
      }
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.upsertChatSessionRecord({
        id: newSessionId,
        user_id: ownerUserId,
        title,
        mode: source.mode,
        pinned: false,
        folder_id: source.folder_id,
        project_id: source.studio_project_id,
        settings: source.settings,
        created_at: now,
        updated_at: now,
      });

      const idMap = new Map<string, string>();
      for (let i = 0; i < messagesToCopy.length; i += 1) {
        const m = messagesToCopy[i];
        const clonedId = `${newSessionId}_m_${i}_${Math.random().toString(36).slice(2, 5)}`;
        idMap.set(m.id, clonedId);
        this.appendChatMessageRecord({
          id: clonedId,
          session_id: newSessionId,
          user_id: ownerUserId,
          role: m.role,
          content: m.content,
          agent_role: m.agent_role,
          parent_message_id: m.parent_message_id ? idMap.get(m.parent_message_id) || null : null,
          branch_index: 0,
          is_active_branch: true,
          attachments: m.attachments,
          telemetry: m.telemetry,
          citations: m.citations,
          created_at: m.created_at,
        });
      }
      this.db.exec('COMMIT');
      return { session_id: newSessionId, title, copied_messages: messagesToCopy.length };
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      throw err;
    }
  }

  public getChatSessionMessagesRelational(
    sessionId: string,
    limit = 250
  ): Array<{
    id: string;
    session_id: string;
    role: string;
    content: string;
    agent_role: string | null;
    created_at: string;
  }> {
    if (this.isClosed()) return [];
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    return this.stmt(
        'SELECT id, session_id, role, content, agent_role, created_at FROM chat_messages WHERE session_id = ? AND is_active_branch = 1 ORDER BY created_at ASC LIMIT ?'
      )
      .all(String(sessionId), safeLimit) as Array<{
      id: string;
      session_id: string;
      role: string;
      content: string;
      agent_role: string | null;
      created_at: string;
    }>;
  }

  public deleteChatSessionRecord(sessionId: string): boolean {
    if (this.isClosed()) return false;
    const res = this.stmt('DELETE FROM chat_sessions WHERE id = ?').run(String(sessionId));
    return Number(res.changes || 0) > 0;
  }

  public migrateLegacyChatSessionsSnapshotIfNeeded(
    loadNamespace: <T>(namespace: string) => T | null
  ): number {
    if (this.isClosed()) return 0;
    const countRow = this.stmt('SELECT COUNT(*) as cnt FROM chat_sessions').get() as { cnt: number };
    if (Number(countRow?.cnt || 0) > 0) return 0;

    const legacy = loadNamespace<Array<[string, any]>>('chat_sessions');
    if (!Array.isArray(legacy) || legacy.length === 0) return 0;

    let migrated = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [, sess] of legacy) {
        if (!sess?.session_id) continue;
        this.upsertChatSessionRecord({
          id: String(sess.session_id),
          title: String(sess.title || 'Conversa'),
          mode: String(sess.first_intent || 'standard'),
          created_at: String(sess.last_activity || nowIso()),
          updated_at: String(sess.last_activity || nowIso()),
        });
        if (Array.isArray(sess.messages)) {
          for (let i = 0; i < sess.messages.length; i += 1) {
            const m = sess.messages[i];
            this.appendChatMessageRecord({
              id: `${sess.session_id}_m_${m.id ?? i}`,
              session_id: String(sess.session_id),
              role: String(m.role || 'user'),
              content: String(m.content || ''),
              created_at: String(m.created_at || nowIso()),
            });
          }
        }
        migrated += 1;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return migrated;
  }

  public appendCodingMessage(input: {
    session_id: string;
    project_id?: string | null;
    role: string;
    content: string;
    tool_calls?: unknown[];
    tool_call_id?: string | null;
    tool_name?: string | null;
  }) {
    const createdAt = nowIso();
    const info = this.stmt(
        `INSERT INTO coding_session_messages
          (session_id, project_id, role, content, tool_calls_json, tool_call_id, tool_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.session_id.slice(0, 128),
        input.project_id ? String(input.project_id).slice(0, 128) : null,
        String(input.role || 'user').slice(0, 32),
        String(input.content || '').slice(0, 32000),
        input.tool_calls ? JSON.stringify(input.tool_calls) : null,
        input.tool_call_id ? String(input.tool_call_id).slice(0, 128) : null,
        input.tool_name ? String(input.tool_name).slice(0, 128) : null,
        createdAt
      );
    return {
      id: Number(info.lastInsertRowid || Date.now()),
      session_id: input.session_id,
      project_id: input.project_id || null,
      role: input.role,
      content: input.content,
      tool_calls: input.tool_calls,
      tool_call_id: input.tool_call_id || null,
      tool_name: input.tool_name || null,
      created_at: createdAt,
    };
  }

  public listCodingMessages(sessionId: string) {
    if (this.isClosed()) return [];
    const rows = this.stmt('SELECT * FROM coding_session_messages WHERE session_id = ? ORDER BY id ASC LIMIT 200')
      .all(String(sessionId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      session_id: String(row.session_id),
      project_id: row.project_id ? String(row.project_id) : null,
      role: String(row.role),
      content: String(row.content),
      tool_calls: row.tool_calls_json ? safeJsonParse<unknown[]>(String(row.tool_calls_json), undefined as any) : undefined,
      tool_call_id: row.tool_call_id ? String(row.tool_call_id) : null,
      tool_name: row.tool_name ? String(row.tool_name) : null,
      created_at: String(row.created_at),
    }));
  }

  public clearCodingMessages(sessionId: string): number {
    if (this.isClosed()) return 0;
    const res = this.stmt('DELETE FROM coding_session_messages WHERE session_id = ?')
      .run(String(sessionId));
    return Number(res.changes || 0);
  }

  public appendAgentHistoryMessage(
    agentRole: string,
    sessionId: string,
    role: 'user' | 'assistant' | 'tool',
    content: string,
    ownerUserId: string = LEGACY_OWNER_USER_ID
  ) {
    const createdAt = nowIso();
    const owner = normalizeOwnerUserId(ownerUserId).slice(0, 64);
    const info = this.stmt(
        `INSERT INTO agent_conversation_history (owner_user_id, agent_role, session_id, role, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        owner,
        normalizeAgentRoleSlug(agentRole),
        String(sessionId || 'default').slice(0, 128),
        role,
        String(content || '').slice(0, 32000),
        createdAt
      );
    return {
      id: Number(info.lastInsertRowid || Date.now()),
      owner_user_id: owner,
      agent_role: normalizeAgentRoleSlug(agentRole),
      session_id: String(sessionId || 'default'),
      role,
      content,
      created_at: createdAt,
    };
  }

  public listAgentHistoryMessages(
    agentRole: string,
    sessionId = 'default',
    ownerUserId: string = LEGACY_OWNER_USER_ID
  ) {
    if (this.isClosed()) return [];
    const rows = this.stmt(
        `SELECT * FROM agent_conversation_history
         WHERE owner_user_id = ? AND agent_role = ? AND session_id = ?
         ORDER BY id ASC LIMIT 200`
      )
      .all(
        normalizeOwnerUserId(ownerUserId).slice(0, 64),
        normalizeAgentRoleSlug(agentRole),
        String(sessionId || 'default')
      ) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      owner_user_id: String(row.owner_user_id),
      agent_role: String(row.agent_role),
      session_id: String(row.session_id),
      role: String(row.role),
      content: String(row.content),
      created_at: String(row.created_at),
    }));
  }
}

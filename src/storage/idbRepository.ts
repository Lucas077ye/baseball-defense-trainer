import { prepareScenario, replaySession, type SetupState } from '../state/setup';
// 异步 IndexedDB 会话仓储：完整 JSON、迁移旧 localStorage、事务完成后才成功。
import type { ScenarioSession } from '../state/scenario';
import {
  SessionStorageError,
  decodeSessionJson,
  encodeSession,
  encodeSessionJson,
  inspectSession,
  type StorageLike,
} from '../state/sessionCodec';

export const IDB_NAME = 'baseball-tactics-workbench';
export const IDB_VERSION = 1;
export const SESSIONS_STORE = 'sessions';
export const META_STORE = 'meta';
export const MIGRATION_KEY = 'ls-v1-migrated';
export const LEGACY_PREFIX = 'baseball-tactics:v1:sessions:';

interface SessionRecord {
  readonly id: string;
  readonly name: string;
  readonly json: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface MetaRecord {
  readonly key: string;
  readonly value: string;
}

export interface MigrationIssue {
  readonly key: string;
  readonly id: string | null;
  readonly reason: string;
  readonly raw?: string;
}

export interface MigrationReport {
  readonly migrated: number;
  readonly skippedExisting: number;
  readonly issues: readonly MigrationIssue[];
  readonly completed: boolean;
}

export interface IdbRepositoryDeps {
  readonly idFactory: () => string;
  readonly timeFactory: () => string;
  readonly localStorage?: StorageLike | null;
  readonly indexedDB?: IDBFactory | null;
  readonly timeoutMs?: number;
}

const failure = (error: unknown): SessionStorageError => {
  if (error instanceof SessionStorageError) return error;
  const name = (error as { name?: string } | null)?.name ?? '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'QuotaExceededError' || /quota|space/i.test(message)) {
    return new SessionStorageError('quota', '本地存储空间不足：' + message);
  }
  if (name === 'SecurityError' || /security|denied|permission/i.test(message)) {
    return new SessionStorageError('security', '存储无权限：' + message);
  }
  return new SessionStorageError('io', '存储失败：' + message);
};

export class IndexedDbSessionRepository {
  private readonly deps: IdbRepositoryDeps;
  private readonly timeoutMs: number;
  private db: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;
  private closed = false;
  lastMigration: MigrationReport | null = null;
  lastImportRecovered = false;
  onClosed: ((reason: string) => void) | null = null;

  constructor(deps: IdbRepositoryDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? 8000;
  }

  private factory(): IDBFactory {
    const factory = this.deps.indexedDB ?? (typeof indexedDB !== 'undefined' ? indexedDB : null);
    if (!factory) throw new SessionStorageError('io', '当前浏览器不支持 IndexedDB');
    return factory;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.db) return Promise.resolve(this.db);
    if (this.opening) return this.opening;
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        reject(new SessionStorageError('io', '打开本地数据库超时，请刷新后重试'));
      }, this.timeoutMs);
      let request: IDBOpenDBRequest;
      try {
        request = this.factory().open(IDB_NAME, IDB_VERSION);
      } catch (error) {
        clearTimeout(timer);
        finished = true;
        reject(failure(error));
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
          db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => {
        if (finished) {
          request.result.close();
          return;
        }
        finished = true;
        clearTimeout(timer);
        const db = request.result;
        this.db = db;
        this.closed = false;
        db.onversionchange = () => {
          db.close();
          this.db = null;
          this.closed = true;
          this.onClosed?.('数据库已在其他页面升级，本页存储连接已关闭，请刷新。');
        };
        resolve(db);
      };
      request.onerror = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(failure(request.error));
      };
      request.onblocked = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(new SessionStorageError('io', '数据库被其他页面占用，请关闭其他标签页后重试'));
      };
    }).finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new SessionStorageError('io', '数据库连接已关闭，请刷新页面');
  }

  private async dbReady(): Promise<IDBDatabase> {
    this.assertOpen();
    return this.openDb();
  }

  private withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new SessionStorageError('io', `${label}超时，请重试`)), this.timeoutMs);
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(failure(error)); },
      );
    });
  }

  private readRecord(id: string): Promise<SessionRecord | undefined> {
    return this.dbReady().then((db) => new Promise<SessionRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(SESSIONS_STORE, 'readonly');
      let value: SessionRecord | undefined;
      const request = tx.objectStore(SESSIONS_STORE).get(id);
      request.onsuccess = () => { value = request.result as SessionRecord | undefined; };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(failure(tx.error));
      tx.onabort = () => reject(failure(tx.error ?? new Error('事务中止')));
    }));
  }

  private readAll(): Promise<SessionRecord[]> {
    return this.dbReady().then((db) => new Promise<SessionRecord[]>((resolve, reject) => {
      const tx = db.transaction(SESSIONS_STORE, 'readonly');
      let value: SessionRecord[] = [];
      const request = tx.objectStore(SESSIONS_STORE).getAll();
      request.onsuccess = () => { value = (request.result as SessionRecord[]) ?? []; };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(failure(tx.error));
      tx.onabort = () => reject(failure(tx.error ?? new Error('事务中止')));
    }));
  }

  private readMeta(key: string): Promise<string | null> {
    return this.dbReady().then((db) => new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readonly');
      let value: string | null = null;
      const request = tx.objectStore(META_STORE).get(key);
      request.onsuccess = () => {
        const record = request.result as MetaRecord | undefined;
        value = record?.value ?? null;
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(failure(tx.error));
      tx.onabort = () => reject(failure(tx.error ?? new Error('事务中止')));
    }));
  }

  private async writeRecord(record: SessionRecord): Promise<void> {
    const db = await this.dbReady();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SESSIONS_STORE, 'readwrite');
      tx.objectStore(SESSIONS_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure(tx.error));
      tx.onabort = () => reject(failure(tx.error ?? new Error('事务中止')));
    });
  }

  private async saveValidated(session: ScenarioSession, createdAt?: string): Promise<string> {
    const json = encodeSessionJson(encodeSession(session));
    decodeSessionJson(json);
    const now = this.deps.timeFactory();
    await this.writeRecord({
      id: session.id,
      name: session.name,
      json,
      createdAt: createdAt ?? now,
      updatedAt: now,
    });
    return json;
  }

  async save(session: ScenarioSession): Promise<void> {
    const existing = await this.readRecord(session.id);
    await this.saveValidated(session, existing?.createdAt);
  }

  /** 仅恢复已知的旧版回退游标故障；不篡改快照或删除历史。 */
  async saveReplay(base: ScenarioSession, replayed: ScenarioSession): Promise<{ session: ScenarioSession; recovered: boolean }> {
    try {
      await this.save(replayed);
      return { session: replayed, recovered: false };
    } catch (error) {
      if (!isReplayCursorError(error) || !base.setup) throw error;
      const raw = encodeSessionJson(encodeSession(base));
      const fresh = await this.archiveAndRestart(raw, base.setup, replayed.name);
      return { session: fresh, recovered: true };
    }
  }

  private async archiveAndRestart(raw: string, setup: SetupState, name: string): Promise<ScenarioSession> {
    const id = await this.uniqueId();
    const fresh = replaySession(prepareScenario(setup, { id, name })).session;
    const json = encodeSessionJson(encodeSession(fresh));
    decodeSessionJson(json);
    const now = this.deps.timeFactory();
    const db = await this.dbReady();
    // 原始故障包与新的可用情景原子提交；任一失败都不切换 UI。
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([SESSIONS_STORE, META_STORE], 'readwrite');
      tx.objectStore(META_STORE).put({key:'replay-recovery:'+id,value:JSON.stringify({name,createdAt:now,reason:'legacy-action-cursor',raw})});
      tx.objectStore(SESSIONS_STORE).add({id,name,json,createdAt:now,updatedAt:now});
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(failure(tx.error));
      tx.onabort=()=>reject(failure(tx.error ?? new Error('恢复事务中止')));
    });
    return fresh;
  }

  async exportReplayRecoveries(): Promise<string | null> {
    const db=await this.dbReady();
    const records=await new Promise<MetaRecord[]>((resolve,reject)=>{
      const tx=db.transaction(META_STORE,'readonly');
      let values:MetaRecord[]=[];
      const request=tx.objectStore(META_STORE).getAll();
      request.onsuccess=()=>{values=request.result as MetaRecord[];};
      tx.oncomplete=()=>resolve(values);
      tx.onerror=()=>reject(failure(tx.error));
      tx.onabort=()=>reject(failure(tx.error ?? new Error('读取中止')));
    });
    const backups=records.filter(item=>item.key.startsWith('replay-recovery:')).map(item=>({key:item.key,...JSON.parse(item.value)}));
    return backups.length ? JSON.stringify({format:'baseball-replay-recovery-v1',backups}) : null;
  }

  async open(id: string): Promise<ScenarioSession> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new SessionStorageError('corrupt', `会话 id 非法：${id}`);
    const record = await this.readRecord(id);
    if (!record) throw new SessionStorageError('corrupt', `会话不存在：${id}`);
    try {
      return decodeSessionJson(record.json);
    } catch (error) {
      throw new SessionStorageError('corrupt', '会话损坏：' + (error instanceof Error ? error.message : String(error)));
    }
  }

  async list(): Promise<{ id: string; name: string }[]> {
    const records = await this.readAll();
    return records
      .map((record) => {
        try {
          const meta = inspectSession(JSON.parse(record.json) as unknown);
          return { id: record.id, name: meta.name };
        } catch {
          return { id: record.id, name: '(损坏)' };
        }
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async rename(id: string, name: string): Promise<void> {
    const session = await this.open(id);
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new SessionStorageError('corrupt', '名称不能为空');
    }
    await this.save({ ...session, name: name.trim() });
  }

  async copy(id: string, name?: string): Promise<string> {
    const session = await this.open(id);
    const newId = await this.uniqueId();
    await this.save({ ...session, id: newId, name: name ?? session.name });
    return newId;
  }

  async remove(id: string): Promise<void> {
    const db = await this.dbReady();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SESSIONS_STORE, 'readwrite');
      tx.objectStore(SESSIONS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure(tx.error));
      tx.onabort = () => reject(failure(tx.error ?? new Error('事务中止')));
    });
  }

  async export(id: string): Promise<string> {
    const session = await this.open(id);
    return encodeSessionJson(encodeSession(session));
  }

  async importNew(json: string): Promise<string> {
    this.lastImportRecovered = false;
    let session: ScenarioSession;
    try { session = decodeSessionJson(json); }
    catch (error) {
      if (!isReplayCursorError(error)) throw error;
      // decode 已完成尺寸/结构检查才会到引用游标校验；prepareScenario 再校验 Setup。
      const original = JSON.parse(json).scenario;
      const fresh = await this.archiveAndRestart(json, original.setup, original.name);
      this.lastImportRecovered = true;
      return fresh.id;
    }
    const newId = await this.uniqueId();
    await this.save({ ...session, id: newId });
    return newId;
  }

  async has(id: string): Promise<boolean> {
    return (await this.readRecord(id)) !== undefined;
  }

  private async uniqueId(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = this.deps.idFactory();
      if (!(await this.has(id))) return id;
    }
    throw new SessionStorageError('corrupt', '无法生成唯一会话 ID');
  }

  /** 打开数据库并执行一次迁移（有标记则跳过）。 */
  init(): Promise<MigrationReport> {
    return this.withTimeout((async () => {
      await this.dbReady();
      return this.migrateLegacyOnce();
    })(), '初始化本地数据库');
  }

  async migrateLegacyOnce(): Promise<MigrationReport> {
    const totalMarker = await this.readMeta(MIGRATION_KEY);
    if (totalMarker === 'done') {
      const report: MigrationReport = { migrated: 0, skippedExisting: 0, issues: [], completed: true };
      this.lastMigration = report;
      return report;
    }
    const storage = this.deps.localStorage;
    if (!storage) {
      const report: MigrationReport = { migrated: 0, skippedExisting: 0, issues: [], completed: true };
      this.lastMigration = report;
      return report;
    }
    const keys: string[] = [];
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(LEGACY_PREFIX)) keys.push(key);
      }
    } catch (error) {
      throw failure(error);
    }

    const candidates: { key: string; id: string; session: ScenarioSession; json: string }[] = [];
    const issues: MigrationIssue[] = [];
    for (const key of keys) {
      const id = key.slice(LEGACY_PREFIX.length);
      const raw = storage.getItem(key);
      if (raw === null) continue;
      if ((await this.readMeta(`migrated:${key}`)) === 'done') continue;
      try {
        const session = decodeSessionJson(raw);
        if (session.id !== id) {
          issues.push({ key, id, raw, reason: `键后缀与存档 id 不一致（${session.id}）` });
          continue;
        }
        candidates.push({ key, id, session, json: raw });
      } catch (error) {
        issues.push({ key, id, raw, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    let migrated = 0;
    let skippedExisting = 0;
    if (candidates.length > 0) {
      const db = await this.dbReady();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([SESSIONS_STORE, META_STORE], 'readwrite');
        const sessions = tx.objectStore(SESSIONS_STORE);
        const meta = tx.objectStore(META_STORE);
        for (const item of candidates) {
          // 检查与写入同一事务；add 避免覆盖既有同 ID 记录。
          const probe = sessions.get(item.id);
          probe.onsuccess = () => {
            const exists = probe.result !== undefined;
            if (exists) {
              skippedExisting += 1;
            } else {
              const now = this.deps.timeFactory();
              sessions.add({
                id: item.session.id,
                name: item.session.name,
                json: encodeSessionJson(encodeSession(item.session)),
                createdAt: now,
                updatedAt: now,
              } satisfies SessionRecord);
              migrated += 1;
            }
            meta.put({ key: `migrated:${item.key}`, value: 'done' } satisfies MetaRecord);
          };
          probe.onerror = () => {
            try { tx.abort(); } catch { /* ignore */ }
            reject(failure(probe.error));
          };
        }
        if (issues.length === 0) meta.put({ key: MIGRATION_KEY, value: 'done' } satisfies MetaRecord);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(failure(tx.error));
        tx.onabort = () => reject(failure(tx.error ?? new Error('迁移事务中止')));
      });
    } else {
      const db = await this.dbReady();
      if (issues.length === 0) {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(META_STORE, 'readwrite');
          tx.objectStore(META_STORE).put({ key: MIGRATION_KEY, value: 'done' } satisfies MetaRecord);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(failure(tx.error));
          tx.onabort = () => reject(failure(tx.error ?? new Error('迁移标记事务中止')));
        });
      }
    }
    const report: MigrationReport = {
      migrated,
      skippedExisting,
      issues,
      completed: issues.length === 0,
    };
    this.lastMigration = report;
    return report;
  }
  /** 只读查询：不触发持久化申请。 */
  static async persistenceStatus(): Promise<'persisted' | 'not-persisted' | 'unsupported'> {
    if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return 'unsupported';
    try {
      return (await navigator.storage.persisted()) ? 'persisted' : 'not-persisted';
    } catch {
      return 'unsupported';
    }
  }

  /** 用户手势触发的明确申请。 */
  static async requestPersistence(): Promise<'persisted' | 'granted' | 'denied' | 'unsupported'> {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return 'unsupported';
    try {
      if (await navigator.storage.persisted()) return 'persisted';
      return (await navigator.storage.persist()) ? 'granted' : 'denied';
    } catch {
      return 'unsupported';
    }
  }
}

function isReplayCursorError(error: unknown): boolean {
  return error instanceof RangeError && error.message === '快照 actionCursor 超出分支 action 范围';
}

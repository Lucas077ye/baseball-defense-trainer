// 本地存档适配层（M4-B）：计算核心不依赖 DOM，通过注入 StorageLike。
//
// 命名空间独立：baseball-tactics:v1:*（不触碰旧产品键）。
// 失败必须抛出可读错误，绝不把未写入成功的数据标记为已保存。

import { decodeBundleJson } from './codec';

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StorageFailureKind = 'quota' | 'security' | 'corrupt' | 'io';

export class StorageFailure extends Error {
  readonly kind: StorageFailureKind;
  constructor(kind: StorageFailureKind, message: string) {
    super(message);
    this.name = 'StorageFailure';
    this.kind = kind;
  }
}

const NAMESPACE = 'baseball-tactics:v1';
const NAME_PATTERN = /^[^:\u0000-\u001f]{1,64}$/;

export class LocalSessionStore {
  private readonly storage: StorageLike;
  private readonly namespace: string;

  constructor(storage: StorageLike, namespace: string = NAMESPACE) {
    this.storage = storage;
    this.namespace = namespace;
  }

  private key(name: string): string {
    if (!NAME_PATTERN.test(name)) {
      throw new StorageFailure('corrupt', `存档名非法：${name}`);
    }
    return `${this.namespace}:${name}`;
  }

  private guard<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof StorageFailure) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const lower = message.toLowerCase();
      if (lower.includes('quota') || lower.includes('space')) {
        throw new StorageFailure('quota', '本地存储空间不足：' + message);
      }
      if (lower.includes('security') || lower.includes('denied') || lower.includes('permission')) {
        throw new StorageFailure('security', '本地存储无权限：' + message);
      }
      throw new StorageFailure('io', '本地存储读写失败：' + message);
    }
  }

  save(name: string, bundleJson: string): void {
    const key = this.key(name);
    if (typeof bundleJson !== 'string' || bundleJson.length === 0) {
      throw new StorageFailure('corrupt', '存档内容为空');
    }
    this.guard(() => this.storage.setItem(key, bundleJson));
  }

  load(name: string, validate: (value: string) => void = decodeBundleJson): string {
    const key = this.key(name);
    const value = this.guard(() => this.storage.getItem(key));
    if (value === null) throw new StorageFailure('corrupt', `存档不存在：${name}`);
    if (validate) {
      try {
        validate(value);
      } catch (error) {
        throw new StorageFailure('corrupt', '存档损坏：' + (error instanceof Error ? error.message : String(error)));
      }
    }
    return value;
  }

  list(): string[] {
    const prefix = `${this.namespace}:`;
    const names: string[] = [];
    const length = this.storage.length;
    for (let index = 0; index < length; index += 1) {
      const key = this.guard(() => this.storage.key(index));
      if (key && key.startsWith(prefix)) names.push(key.slice(prefix.length));
    }
    return names.sort();
  }

  remove(name: string): void {
    const key = this.key(name);
    this.guard(() => this.storage.removeItem(key));
  }

  /** 复制存档；目标已存在时不覆盖，返回 false。 */
  copy(from: string, to: string): boolean {
    if (this.list().includes(to)) return false;
    const value = this.load(from);
    this.save(to, value);
    return true;
  }

  /** 导入为新的存档 id；已存在同名时不覆盖，返回 false；数据先经调用方校验。 */
  importNew(name: string, bundleJson: string, validate: (value: string) => void = decodeBundleJson): boolean {
    if (this.list().includes(name)) return false;
    if (validate) {
      try {
        validate(bundleJson);
      } catch (error) {
        throw new StorageFailure('corrupt', '导入数据非法：' + (error instanceof Error ? error.message : String(error)));
      }
    }
    this.save(name, bundleJson);
    return true;
  }
}

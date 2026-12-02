// PWA 离线状态：生产构建注册 SW；开发不注册；更新/刷新必须用户确认且先保存/暂停。
import { useEffect, useRef, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type CacheStatus = 'preparing' | 'ready' | 'failed' | 'unsupported' | 'dev';

export default function PwaStatus({ canUpdate }: { readonly canUpdate: boolean }) {
  const [status, setStatus] = useState<CacheStatus>('preparing');
  const [online, setOnline] = useState(() => navigator.onLine);
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [refreshAvailable, setRefreshAvailable] = useState(false);
  const [buildId, setBuildId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installHint, setInstallHint] = useState<string | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadRef = useRef(false);
  const hadControllerRef = useRef(false);
  const registerRef = useRef<() => Promise<void>>(async () => {});

  const verify = async (registration: ServiceWorkerRegistration): Promise<boolean> => {
    const worker = registration.active;
    if (!worker) {
      setStatus('preparing');
      return false;
    }
    setStatus('preparing');
    setError(null);
    const result = await new Promise<{ ok: boolean; buildId?: string; reason?: string }>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve({ ok: false, reason: '缓存校验超时' }), 4000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        const data = event.data ?? {};
        if (data.type === 'CACHE_STATUS') {
          resolve({ ok: Boolean(data.ok), buildId: data.buildId, reason: data.missing?.length ? '缺少预缓存资源' : '缓存未确认' });
        }
      };
      try {
        worker.postMessage({ type: 'VERIFY_CACHE' }, [channel.port2]);
      } catch (cause) {
        clearTimeout(timer);
        resolve({ ok: false, reason: (cause as Error).message });
      }
    });
    if (result.ok) {
      setStatus('ready');
      setBuildId(result.buildId ?? null);
      return true;
    }
    setStatus('failed');
    setError(result.reason ?? '当前版本缓存不完整');
    return false;
  };

  const repair = async (registration: ServiceWorkerRegistration): Promise<boolean> => {
    const worker = registration.active;
    if (!worker) return false;
    return new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(false), 8000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        const data = event.data ?? {};
        resolve(data.type === 'REPAIR_STATUS' ? Boolean(data.ok) : false);
      };
      try {
        worker.postMessage({ type: 'REPAIR_CACHE' }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        resolve(false);
      }
    });
  };
  const register = async () => {
    setStatus('preparing');
    setError(null);
    const existing = registrationRef.current;
    if (existing) {
      if (!existing.active) {
        try { await existing.unregister(); } catch { /* 忽略 */ }
        registrationRef.current = null;
        return register();
      }
      try {
        await existing.update();
        if (existing.waiting) {
          setWaiting(existing.waiting);
          setDismissed(false);
        }
      } catch (cause) {
        setError((cause as Error).message);
      }
      if (!(await verify(existing)) && (await repair(existing))) {
        await verify(existing);
      }
      return;
    }
    try {
      const registration = await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), {
        scope: './',
        updateViaCache: 'none',
      });
      registrationRef.current = registration;
      if (registration.waiting) {
        setWaiting(registration.waiting);
        setDismissed(false);
      }
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            setWaiting(worker);
            setDismissed(false);
          }
        });
      });
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'redundant') {
          setStatus('failed');
          setError('Service Worker 安装失败，资源未就绪；可重试');
        }
      });
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Service Worker 安装超时，可重试')), 8000)),
      ]);
      if (!(await verify(registration)) && (await repair(registration))) {
        await verify(registration);
      }
    } catch (cause) {
      setStatus('failed');
      setError((cause as Error).message);
    }
  };
  registerRef.current = register;

  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      setStatus('unsupported');
      return;
    }
    if (!import.meta.env.PROD) {
      setStatus('dev');
      return;
    }
    hadControllerRef.current = Boolean(navigator.serviceWorker.controller);
    void registerRef.current();
    const onController = () => {
      const firstControl = !hadControllerRef.current;
      hadControllerRef.current = true;
      if (reloadRef.current) {
        window.location.reload();
        return;
      }
      if (firstControl) {
        // 首次控制不是“新版本”，只重新校验，不提示刷新。
        setRefreshAvailable(false);
        const reg = registrationRef.current;
        if (reg) void verify(reg);
        return;
      }
      setRefreshAvailable(true);
      const reg = registrationRef.current;
      if (reg?.active) void verify(reg);
    };
    navigator.serviceWorker.addEventListener('controllerchange', onController);
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onController);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstallPrompt);
    };
  }, []);

  const label = status === 'ready'
    ? '已缓存'
    : status === 'preparing'
      ? '准备中'
      : status === 'failed'
        ? '失败'
        : status === 'dev'
          ? '开发模式'
          : '不支持';

  const guardCanUpdate = (): boolean => {
    if (canUpdate) return true;
    setError('请先暂停并保存当前局面，关闭未确认编辑后再更新；保存失败时不要更新。');
    return false;
  };

  const checkUpdate = async () => {
    setChecking(true);
    try {
      const reg = registrationRef.current;
      if (!reg) {
        await registerRef.current();
      } else {
        await reg.update();
        if (reg.waiting) {
          setWaiting(reg.waiting);
          setDismissed(false);
        }
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const updateAndReload = () => {
    if (!waiting) return;
    if (!guardCanUpdate()) return;
    reloadRef.current = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  const refreshPage = () => {
    if (!guardCanUpdate()) return;
    window.location.reload();
  };

  const install = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome !== 'accepted') setInstallHint('已取消安装；不影响继续使用。');
    setInstallPrompt(null);
  };

  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);

  return (
    <details className="tt-pwa">
      <summary aria-label="离线与安装状态">离线：{label}{online ? '' : ' · 网络离线'}</summary>
      <div className="tt-pwa-body">
        <p>
          缓存：{status === 'ready'
            ? `已缓存版本 ${buildId ?? '未知'}（active worker 校验通过；当前页面是否最新以更新/刷新提示为准）`
            : status === 'preparing'
              ? '准备中…'
              : status === 'failed'
                ? '失败，可重试'
                : status === 'dev'
                  ? '开发模式不注册 Service Worker'
                  : '当前浏览器不支持'}
        </p>
        {waiting ? <p>新版本已下载，等待你确认更新；当前页面仍是旧版本。</p> : null}
        {refreshAvailable ? <p>新版本已激活；刷新页面后生效（当前页面仍可能为旧版本）。</p> : null}
        <p>网络：{online ? '在线' : '离线'}</p>
        {error ? <p className="tt-error" role="alert">{error}</p> : null}
        {refreshAvailable ? (
          <button type="button" onClick={refreshPage} disabled={!canUpdate}>刷新以使用新版本</button>
        ) : null}
        {refreshAvailable && !canUpdate ? <p className="tt-hint">当前有未保存/未暂停局面，暂不能刷新。</p> : null}
        {waiting && !dismissed ? (
          <div className="tt-row">
            <button type="button" className="tt-primary" onClick={updateAndReload} disabled={!canUpdate || checking}>更新并刷新</button>
            <button type="button" onClick={() => setDismissed(true)}>稍后</button>
          </div>
        ) : null}
        {waiting && !canUpdate && !dismissed ? <p className="tt-hint">更新前需先暂停并保存当前局面，且没有未确认编辑。</p> : null}
        {waiting && dismissed ? (
          <button type="button" onClick={() => { setDismissed(false); }}>再次查看更新</button>
        ) : null}
        <div className="tt-row">
          <button type="button" onClick={() => { void checkUpdate(); }} disabled={checking}>检查更新</button>
          <button type="button" onClick={() => { void registerRef.current(); }} disabled={status === 'preparing' || checking}>重试注册/校验</button>
        </div>
        {installPrompt ? <button type="button" onClick={() => { void install(); }}>安装到主屏幕</button> : null}
        {installHint ? <p className="tt-hint">{installHint}</p> : null}
        {isIos && !installPrompt ? <p className="tt-hint">iOS：Safari 分享 → “添加到主屏幕”；不依赖安装即可使用。</p> : null}
      </div>
    </details>
  );
}

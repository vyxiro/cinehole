import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { stateApi } from '../api/client';
import type { AppSettings, AppState, MediaItem, WatchHistoryEntry } from '../types';

export interface ToastMessage {
  id: string;
  title: string;
  message?: string;
  type?: 'info' | 'success' | 'error';
}

interface AppContextValue {
  state: AppState | null;
  loading: boolean;
  toasts: ToastMessage[];
  notify: (title: string, message?: string, type?: ToastMessage['type']) => void;
  dismissToast: (id: string) => void;
  refreshState: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  toggleBookmark: (item: MediaItem) => Promise<void>;
  isBookmarked: (id: string) => boolean;
  recordWatchProgress: (entry: Omit<WatchHistoryEntry, 'updatedAt'>) => Promise<void>;
  removeHistoryItem: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  setFullState: (next: AppState) => void;
}

const AppContext = createContext<AppContextValue | null>(null);
const LOCAL_PROFILE_KEY = 'cinehole_personal_profile_v1';

function readLocalProfile(): {
  history?: WatchHistoryEntry[];
  bookmarks?: MediaItem[];
  theme?: 'dark' | 'light';
  activeExtensionId?: string;
  preferredAudioLang?: string;
  preferredSubtitleLang?: string;
} | null {
  try {
    const raw = localStorage.getItem(LOCAL_PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalProfile(next: AppState) {
  try {
    localStorage.setItem(
      LOCAL_PROFILE_KEY,
      JSON.stringify({
        history: next.history || [],
        bookmarks: next.bookmarks || [],
        theme: next.settings?.theme || 'dark',
        activeExtensionId: next.settings?.activeExtensionId || '',
        preferredAudioLang: next.settings?.preferredAudioLang || 'Original',
        preferredSubtitleLang: next.settings?.preferredSubtitleLang || 'en',
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [loading, setLoading] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((title: string, message?: string, type: ToastMessage['type'] = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, title, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const s = await stateApi.get();
      const local = readLocalProfile();
      const patchSettings: Partial<AppSettings> = {};
      if (local?.theme && local.theme !== s.settings?.theme) patchSettings.theme = local.theme;
      if (local?.preferredAudioLang && local.preferredAudioLang !== s.settings?.preferredAudioLang) {
        patchSettings.preferredAudioLang = local.preferredAudioLang;
      }
      if (local?.preferredSubtitleLang && local.preferredSubtitleLang !== s.settings?.preferredSubtitleLang) {
        patchSettings.preferredSubtitleLang = local.preferredSubtitleLang;
      }
      if (
        local?.activeExtensionId &&
        s.extensions.some((e) => e.packageName === local.activeExtensionId) &&
        local.activeExtensionId !== s.settings?.activeExtensionId
      ) {
        patchSettings.activeExtensionId = local.activeExtensionId;
      }

      const needsRestoreHistory =
        local && s.history.length === 0 && s.bookmarks.length === 0 && Boolean(local.history?.length || local.bookmarks?.length);

      if (needsRestoreHistory || Object.keys(patchSettings).length > 0) {
        const mergedSettings = { ...s.settings, ...patchSettings };
        const mergedState: AppState = {
          ...s,
          history: needsRestoreHistory ? local?.history || [] : s.history,
          bookmarks: needsRestoreHistory ? local?.bookmarks || [] : s.bookmarks,
          settings: mergedSettings,
        };
        setState(mergedState);
        writeLocalProfile(mergedState);
        void stateApi
          .save({
            ...(needsRestoreHistory ? { history: mergedState.history, bookmarks: mergedState.bookmarks } : {}),
            ...(Object.keys(patchSettings).length > 0 ? { settings: mergedSettings } : {}),
          })
          .catch(() => {});
      } else {
        setState(s);
        writeLocalProfile(s);
      }
    } catch (err) {
      console.error('Failed to load state', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  useEffect(() => {
    if (state?.settings.theme) {
      document.documentElement.setAttribute('data-theme', state.settings.theme);
    }
  }, [state?.settings.theme]);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setState((prev) => {
      if (!prev) return prev;
      const merged = { ...prev, settings: { ...prev.settings, ...patch } };
      writeLocalProfile(merged);
      return merged;
    });
    const next = await stateApi.save({ settings: patch as AppSettings });
    setState(next);
    writeLocalProfile(next);
  }, []);

  const toggleBookmark = useCallback(
    async (item: MediaItem) => {
      if (!state) return;
      const exists = state.bookmarks.some((b) => b.id === item.id || (b.url && b.url === item.url));
      const nextBookmarks = exists
        ? state.bookmarks.filter((b) => b.id !== item.id && b.url !== item.url)
        : [item, ...state.bookmarks];
      const optimistic = { ...state, bookmarks: nextBookmarks };
      setState(optimistic);
      writeLocalProfile(optimistic);
      const next = await stateApi.save({ bookmarks: nextBookmarks });
      setState(next);
      writeLocalProfile(next);
      notify(exists ? 'Removed from My List' : 'Added to My List', item.title, 'success');
    },
    [state, notify],
  );

  const isBookmarked = useCallback(
    (id: string) => Boolean(state?.bookmarks.some((b) => b.id === id)),
    [state?.bookmarks],
  );

  const recordWatchProgress = useCallback(
    async (entry: Omit<WatchHistoryEntry, 'updatedAt'>) => {
      if (!state || !state.settings.watchHistoryEnabled) return;
      const record: WatchHistoryEntry = { ...entry, updatedAt: Date.now() };
      const filtered = state.history.filter((h) => h.id !== entry.id);
      const nextHistory = [record, ...filtered].slice(0, 60);
      const optimistic = { ...state, history: nextHistory };
      setState(optimistic);
      writeLocalProfile(optimistic);
      await stateApi.save({ history: nextHistory });
    },
    [state],
  );

  const removeHistoryItem = useCallback(
    async (id: string) => {
      if (!state) return;
      const nextHistory = state.history.filter((h) => h.id !== id);
      const optimistic = { ...state, history: nextHistory };
      setState(optimistic);
      writeLocalProfile(optimistic);
      const next = await stateApi.save({ history: nextHistory });
      setState(next);
      writeLocalProfile(next);
    },
    [state],
  );

  const clearHistory = useCallback(async () => {
    if (!state) return;
    const optimistic = { ...state, history: [] };
    setState(optimistic);
    writeLocalProfile(optimistic);
    const next = await stateApi.save({ history: [] });
    setState(next);
    writeLocalProfile(next);
    notify('Watch history cleared', undefined, 'info');
  }, [state, notify]);

  return (
    <AppContext.Provider
      value={{
        state,
        loading,
        toasts,
        notify,
        dismissToast,
        refreshState,
        updateSettings,
        toggleBookmark,
        isBookmarked,
        recordWatchProgress,
        removeHistoryItem,
        clearHistory,
        setFullState: setState,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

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
      setState(s);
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
    setState((prev) => (prev ? { ...prev, settings: { ...prev.settings, ...patch } } : prev));
    const next = await stateApi.save({ settings: patch as AppSettings });
    setState(next);
  }, []);

  const toggleBookmark = useCallback(
    async (item: MediaItem) => {
      if (!state) return;
      const exists = state.bookmarks.some((b) => b.id === item.id || (b.url && b.url === item.url));
      const nextBookmarks = exists
        ? state.bookmarks.filter((b) => b.id !== item.id && b.url !== item.url)
        : [item, ...state.bookmarks];
      setState({ ...state, bookmarks: nextBookmarks });
      const next = await stateApi.save({ bookmarks: nextBookmarks });
      setState(next);
      notify(exists ? 'Removed from Library' : 'Saved to Library', item.title, 'success');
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
      setState((prev) => (prev ? { ...prev, history: nextHistory } : prev));
      await stateApi.save({ history: nextHistory });
    },
    [state],
  );

  const removeHistoryItem = useCallback(
    async (id: string) => {
      if (!state) return;
      const nextHistory = state.history.filter((h) => h.id !== id);
      setState({ ...state, history: nextHistory });
      const next = await stateApi.save({ history: nextHistory });
      setState(next);
    },
    [state],
  );

  const clearHistory = useCallback(async () => {
    if (!state) return;
    setState({ ...state, history: [] });
    const next = await stateApi.save({ history: [] });
    setState(next);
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

'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ActorPublic, ActorRole } from '@brokerforge/shared';
import { api, AuthContext, HealthResponse } from '@/lib/api';

interface AppContextValue {
  actors: ActorPublic[];
  activeActor: ActorPublic | null;
  activeActorId: string | null;
  apiKeyOverride: string;
  apiKeyActorId: string | null;
  auth: AuthContext;
  health: HealthResponse | null;
  healthError: string | null;
  actorsLoading: boolean;
  actorsError: string | null;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  setActiveActorId: (id: string) => void;
  setApiKeyOverride: (key: string) => void;
  setSessionApiKey: (key: string, actorId: string) => void;
  getAuthForActor: (targetActorId?: string | null) => AuthContext;
  refreshActors: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  selectActorForRole: (role: ActorRole) => ActorPublic | null;
}

const AppContext = createContext<AppContextValue | null>(null);

const STORAGE_ACTOR_KEY = 'brokerforge.activeActorId';
const STORAGE_APIKEY_KEY = 'brokerforge.apiKeyOverride';
const STORAGE_APIKEY_ACTOR_KEY = 'brokerforge.apiKeyActorId';
const STORAGE_THEME_KEY = 'brokerforge.theme';

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [actors, setActors] = useState<ActorPublic[]>([]);
  const [activeActorId, setActiveActorIdState] = useState<string | null>(null);
  const [apiKeyOverride, setApiKeyOverrideState] = useState<string>('');
  const [apiKeyActorId, setApiKeyActorIdState] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [actorsLoading, setActorsLoading] = useState<boolean>(true);
  const [actorsError, setActorsError] = useState<string | null>(null);
  const [theme, setThemeState] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    try {
      const savedActor = localStorage.getItem(STORAGE_ACTOR_KEY);
      const savedKey = localStorage.getItem(STORAGE_APIKEY_KEY);
      const savedKeyActor = localStorage.getItem(STORAGE_APIKEY_ACTOR_KEY);
      const savedTheme = localStorage.getItem(STORAGE_THEME_KEY);
      if (savedActor) setActiveActorIdState(savedActor);
      if (savedKey) setApiKeyOverrideState(savedKey);
      if (savedKeyActor) setApiKeyActorIdState(savedKeyActor);
      if (savedTheme === 'light' || savedTheme === 'dark') {
        setThemeState(savedTheme);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const setTheme = useCallback((next: 'dark' | 'light') => {
    setThemeState(next);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const setApiKeyOverride = useCallback((key: string) => {
    setApiKeyOverrideState(key);
    if (!key.trim()) {
      setApiKeyActorIdState(null);
    }
    try {
      localStorage.setItem(STORAGE_APIKEY_KEY, key);
      if (!key.trim()) {
        localStorage.removeItem(STORAGE_APIKEY_ACTOR_KEY);
      }
    } catch {
      // ignore
    }
  }, []);

  const setSessionApiKey = useCallback((key: string, actorId: string) => {
    setApiKeyOverrideState(key);
    setApiKeyActorIdState(actorId);
    setActiveActorIdState(actorId);
    try {
      localStorage.setItem(STORAGE_APIKEY_KEY, key);
      localStorage.setItem(STORAGE_APIKEY_ACTOR_KEY, actorId);
      localStorage.setItem(STORAGE_ACTOR_KEY, actorId);
    } catch {
      // ignore
    }
  }, []);

  const setActiveActorId = useCallback(
    (id: string) => {
      setActiveActorIdState(id);
      if (apiKeyActorId && apiKeyActorId !== id) {
        setApiKeyOverrideState('');
        setApiKeyActorIdState(null);
        try {
          localStorage.removeItem(STORAGE_APIKEY_KEY);
          localStorage.removeItem(STORAGE_APIKEY_ACTOR_KEY);
        } catch {
          // ignore
        }
      }
      try {
        localStorage.setItem(STORAGE_ACTOR_KEY, id);
      } catch {
        // ignore
      }
    },
    [apiKeyActorId]
  );

  const refreshHealth = useCallback(async () => {
    try {
      const h = await api.getHealth();
      setHealth(h);
      setHealthError(null);
    } catch (err) {
      setHealth(null);
      setHealthError(err instanceof Error ? err.message : 'API unreachable');
    }
  }, []);

  const refreshActors = useCallback(async () => {
    setActorsLoading(true);
    try {
      const list = await api.listActors();
      setActors(list);
      setActorsError(null);
      setActiveActorIdState((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setActorsError(err instanceof Error ? err.message : 'Failed to load actors');
    } finally {
      setActorsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshHealth();
    refreshActors();
  }, [refreshHealth, refreshActors]);

  const activeActor = actors.find((a) => a.id === activeActorId) ?? actors[0] ?? null;

  const selectActorForRole = useCallback(
    (role: ActorRole) => {
      if (activeActor && activeActor.roles.includes(role)) {
        return activeActor;
      }
      const match = actors.find((a) => a.roles.includes(role)) ?? null;
      if (match) {
        setActiveActorId(match.id);
      }
      return match;
    },
    [activeActor, actors, setActiveActorId]
  );

  const resolvedActorId = activeActor?.id ?? activeActorId;
  const trimmedApiKey = apiKeyOverride.trim();

  const getAuthForActor = useCallback(
    (targetActorId?: string | null): AuthContext => {
      const target = targetActorId ?? resolvedActorId;
      const keyMatchesTarget =
        Boolean(trimmedApiKey) &&
        (!apiKeyActorId ? target === resolvedActorId : target === apiKeyActorId);
      return {
        actorId: target,
        apiKey: keyMatchesTarget ? trimmedApiKey : null,
      };
    },
    [resolvedActorId, trimmedApiKey, apiKeyActorId]
  );

  const auth: AuthContext = {
    actorId: resolvedActorId,
    apiKey: trimmedApiKey ? trimmedApiKey : null,
  };

  return (
    <AppContext.Provider
      value={{
        actors,
        activeActor,
        activeActorId: resolvedActorId,
        apiKeyOverride,
        apiKeyActorId,
        auth,
        health,
        healthError,
        actorsLoading,
        actorsError,
        theme,
        setTheme,
        setActiveActorId,
        setApiKeyOverride,
        setSessionApiKey,
        getAuthForActor,
        refreshActors,
        refreshHealth,
        selectActorForRole,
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

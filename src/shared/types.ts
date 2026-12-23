export type EngineId = 'web' | 'youtube' | 'spotify';

export type SpotifyMode = 'block_and_skip' | 'stealth_mute_only';

export type ActionType =
  | 'WEB_GHOST'
  | 'WEB_CPU_BACKOFF'
  | 'YT_WARP'
  | 'YT_STATIC_GHOST'
  | 'YT_SEEK_STALL'
  | 'YT_WATCHDOG_RESET'
  | 'YT_SHORTS_SKIP'
  | 'YT_WALL_BYPASS'
  | 'SPOTIFY_MUTE'
  | 'SPOTIFY_TAB_MUTED'
  | 'SPOTIFY_AD_BLOCKED'
  | 'SPOTIFY_AD_LEAK_TRACE'
  | 'SPOTIFY_WARP'
  | 'SPOTIFY_CIRCUIT_BREAKER'
  | 'SPOTIFY_DEEP_SKIP'
  | 'SCROLL_UNLOCK'
  | 'CUSTOM_PICKER';

export type TabStatus = 'STEALTH' | 'WARPING' | 'MUTING' | 'PAUSED' | 'SNOOZED' | 'SYSTEM';

export interface VeilSettings {
  globalEnabled: boolean;
  safeMode: boolean;
  webStealthEnabled: boolean;
  collapseWrappers: boolean;
  youtubeWarpEnabled: boolean;
  youtubeWarpBadge: boolean;
  ytShortsSkip: boolean;
  spotifyGuardEnabled: boolean;
  spotifyMode: SpotifyMode;
  unlockScrollTraps: boolean;
  showBadgeCount: boolean;
  snoozedDomains: Record<string, number>;
  whitelistedDomains: string[];
  customSelectors: Record<string, string[]>;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: number;
  domain: string;
  engine: EngineId;
  action: ActionType;
  detail: string;
  count: number;
  timeSavedMs: number;
}

export interface DailyStat {
  date: string;
  count: number;
  timeSavedMs: number;
  web: number;
  youtube: number;
  spotify: number;
}

export interface EngineCounts {
  web: number;
  youtube: number;
  spotify: number;
}

export interface VeilTelemetry {
  totalNeutralized: number;
  totalTimeSavedMs: number;
  byEngine: EngineCounts;
  dailyStats: Record<string, DailyStat>;
  logs: ActivityLogEntry[];
}

export interface FailSafeState {
  dnrSpotifyActive: boolean;
  youtubeSeekDegraded: boolean;
  youtubeSeekStallCount: number;
  spotifyCircuitBreakerTripped: boolean;
  spotifyBreakerReason: string | null;
  webCpuThrottleMs: number;
  webCpuBackoffActive: boolean;
  updatedAt: number;
}

export interface DiagnosticsSnapshot {
  serviceWorkerAlive: boolean;
  dnrSpotifyActive: boolean;
  spotifySilentRedirectReady: boolean;
  spotifySilentAssetBytes: number;
  youtubeSeekDegraded: boolean;
  youtubeSeekStallCount: number;
  spotifyCircuitBreakerTripped: boolean;
  spotifyBreakerReason: string | null;
  webCpuThrottleMs: number;
  webCpuBackoffActive: boolean;
  mutedTabCount: number;
  snoozedDomains: Record<string, number>;
  storageBytesUsed: number;
  storageValid: boolean;
}

export interface TabRuntimeState {
  tabId: number;
  domain: string;
  engine: EngineId | 'system';
  count: number;
  status: TabStatus;
  mutedByVeil: boolean;
  updatedAt: number;
}

export interface VeilExportPayload {
  schema: 'veil-config';
  version: 2;
  exportedAt: number;
  settings: VeilSettings;
}

export const MAX_ACTIVITY_LOGS = 200;
export const DEFAULT_SNOOZE_MS = 5 * 60 * 1000;
export const DNR_SPOTIFY_RULESET_ID = 'spotify_ad_rules';

export const DEFAULT_SETTINGS: VeilSettings = {
  globalEnabled: true,
  safeMode: false,
  webStealthEnabled: true,
  collapseWrappers: true,
  youtubeWarpEnabled: true,
  youtubeWarpBadge: true,
  ytShortsSkip: true,
  spotifyGuardEnabled: true,
  spotifyMode: 'block_and_skip',
  unlockScrollTraps: false,
  showBadgeCount: true,
  snoozedDomains: {},
  whitelistedDomains: [],
  customSelectors: {},
};

export const DEFAULT_TELEMETRY: VeilTelemetry = {
  totalNeutralized: 0,
  totalTimeSavedMs: 0,
  byEngine: {
    web: 0,
    youtube: 0,
    spotify: 0,
  },
  dailyStats: {},
  logs: [],
};

export const DEFAULT_FAILSAFE_STATE: FailSafeState = {
  dnrSpotifyActive: true,
  youtubeSeekDegraded: false,
  youtubeSeekStallCount: 0,
  spotifyCircuitBreakerTripped: false,
  spotifyBreakerReason: null,
  webCpuThrottleMs: 150,
  webCpuBackoffActive: false,
  updatedAt: 0,
};

export const STORAGE_KEYS = {
  settings: 'veil_settings',
  telemetry: 'veil_telemetry',
} as const;

export type RuntimeMessage =
  | {
      type: 'REPORT_EVENT';
      domain: string;
      engine: EngineId;
      action: ActionType;
      detail: string;
      count?: number;
      timeSavedMs?: number;
    }
  | {
      type: 'SPOTIFY_AD_STATE';
      active: boolean;
      domain?: string;
      detail?: string;
    }
  | {
      type: 'YT_WARP_STATE';
      active: boolean;
      domain?: string;
    }
  | {
      type: 'GET_TAB_STATE';
      tabId: number;
    }
  | {
      type: 'START_ELEMENT_PICKER';
    }
  | {
      type: 'RESTORE_PAGE';
    }
  | {
      type: 'SNOOZE_DOMAIN';
      domain: string;
      durationMs?: number;
    }
  | {
      type: 'CANCEL_SNOOZE';
      domain: string;
    }
  | {
      type: 'SNOOZE_EXPIRED';
      domain: string;
    }
  | {
      type: 'BREAKER_RESET';
    }
  | {
      type: 'ADD_CUSTOM_SELECTOR';
      domain: string;
      selector: string;
    }
  | {
      type: 'REMOVE_CUSTOM_SELECTOR';
      domain: string;
      selector: string;
    }
  | {
      type: 'CLEAR_DOMAIN_SELECTORS';
      domain: string;
    }
  | {
      type: 'REPORT_FAILSAFE_STATUS';
      patch: Partial<FailSafeState>;
    }
  | {
      type: 'RESET_SPOTIFY_BREAKER';
    }
  | {
      type: 'GET_DIAGNOSTICS';
    }
  | {
      type: 'RESET_TELEMETRY';
    };

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

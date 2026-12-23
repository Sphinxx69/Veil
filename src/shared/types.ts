export type EngineId = 'web' | 'youtube' | 'spotify';

export type ActionType =
  | 'WEB_GHOST'
  | 'YT_WARP'
  | 'YT_STATIC_GHOST'
  | 'SPOTIFY_MUTE'
  | 'SPOTIFY_DEEP_SKIP'
  | 'SCROLL_UNLOCK'
  | 'CUSTOM_PICKER';

export type TabStatus = 'STEALTH' | 'WARPING' | 'MUTING' | 'PAUSED' | 'SYSTEM';

export interface VeilSettings {
  globalEnabled: boolean;
  webStealthEnabled: boolean;
  youtubeWarpEnabled: boolean;
  spotifyGuardEnabled: boolean;
  youtubeWarpBadge: boolean;
  spotifyDeepSkip: boolean;
  unlockScrollTraps: boolean;
  showBadgeCount: boolean;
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
  version: 1;
  exportedAt: number;
  settings: VeilSettings;
}

export const DEFAULT_SETTINGS: VeilSettings = {
  globalEnabled: true,
  webStealthEnabled: true,
  youtubeWarpEnabled: true,
  spotifyGuardEnabled: true,
  youtubeWarpBadge: true,
  spotifyDeepSkip: false,
  unlockScrollTraps: false,
  showBadgeCount: true,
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
      type: 'RESET_TELEMETRY';
    };

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

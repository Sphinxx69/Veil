import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Clock,
  Crosshair,
  Disc3,
  ExternalLink,
  Layers,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { HardwareSwitch } from '../components/HardwareSwitch';
import { NoiseOverlay } from '../components/NoiseOverlay';
import { RollingCounter } from '../components/RollingCounter';
import { VeilMark } from '../components/VeilMark';
import { safeSendMessage } from '../shared/safe-chrome';
import {
  clearDomainSelectors,
  getSettings,
  getTelemetry,
  subscribeStorageChanges,
  toggleDomainWhitelist,
  updateSettings,
} from '../shared/storage';
import {
  DEFAULT_FAILSAFE_STATE,
  DEFAULT_SETTINGS,
  DEFAULT_SNOOZE_MS,
  DEFAULT_TELEMETRY,
  type DiagnosticsSnapshot,
  type TabRuntimeState,
  type TabStatus,
  type VeilSettings,
  type VeilTelemetry,
} from '../shared/types';
import {
  formatCompactNumber,
  formatCountdown,
  formatTimeSaved,
  formatTimestamp,
  getEngineLabel,
  isDomainSnoozed,
  isDomainWhitelisted,
  parseTabUrl,
  type ParsedTabInfo,
} from '../shared/utils';

const hasTabsApi = (): boolean =>
  typeof chrome !== 'undefined' && Boolean(chrome.tabs?.query);

export function PopupApp() {
  const [settings, setSettings] = useState<VeilSettings>(DEFAULT_SETTINGS);
  const [telemetry, setTelemetry] = useState<VeilTelemetry>(DEFAULT_TELEMETRY);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [tabInfo, setTabInfo] = useState<ParsedTabInfo>({
    hostname: 'youtube.com',
    engine: 'youtube',
    restricted: false,
  });
  const [tabState, setTabState] = useState<TabRuntimeState | null>(null);
  const [breakerTripped, setBreakerTripped] = useState(DEFAULT_FAILSAFE_STATE.spotifyCircuitBreakerTripped);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [flashActive, setFlashActive] = useState(false);
  const prevTotalRef = useRef<number | null>(null);

  const loadTabAndDiagnostics = useCallback(async (tabId: number | null) => {
    if (tabId !== null) {
      const tabRes = await safeSendMessage<TabRuntimeState | null>({
        type: 'GET_TAB_STATE',
        tabId,
      });
      if (tabRes?.ok && tabRes.data) {
        setTabState(tabRes.data);
      }
    }
    const diagRes = await safeSendMessage<DiagnosticsSnapshot>({ type: 'GET_DIAGNOSTICS' });
    if (diagRes?.ok && diagRes.data) {
      setBreakerTripped(Boolean(diagRes.data.spotifyCircuitBreakerTripped));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const [s, t] = await Promise.all([getSettings(), getTelemetry()]);
      if (!mounted) return;
      setSettings(s);
      setTelemetry(t);
      prevTotalRef.current = t.totalNeutralized;

      if (hasTabsApi()) {
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (!mounted) return;
          if (tab) {
            setTabInfo(parseTabUrl(tab.url));
            if (typeof tab.id === 'number') {
              setActiveTabId(tab.id);
              await loadTabAndDiagnostics(tab.id);
            }
          }
        } catch {
          if (mounted) {
            setTabInfo({ hostname: 'system', engine: 'system', restricted: true });
          }
        }
      }
    })();

    const unsubscribe = subscribeStorageChanges((changes) => {
      if (changes.settings) setSettings(changes.settings);
      if (changes.telemetry) {
        const nextTotal = changes.telemetry.totalNeutralized;
        if (prevTotalRef.current !== null && nextTotal > prevTotalRef.current) {
          setFlashActive(true);
          window.setTimeout(() => setFlashActive(false), 450);
        }
        prevTotalRef.current = nextTotal;
        setTelemetry(changes.telemetry);
        void loadTabAndDiagnostics(activeTabId);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [activeTabId, loadTabAndDiagnostics]);

  const snoozeUntil = useMemo(
    () => (tabInfo.restricted ? null : isDomainSnoozed(tabInfo.hostname, settings.snoozedDomains, nowTick)),
    [nowTick, settings.snoozedDomains, tabInfo.hostname, tabInfo.restricted]
  );

  useEffect(() => {
    if (!snoozeUntil) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [snoozeUntil]);

  const siteWhitelisted = useMemo(
    () => !tabInfo.restricted && isDomainWhitelisted(tabInfo.hostname, settings.whitelistedDomains),
    [settings.whitelistedDomains, tabInfo.hostname, tabInfo.restricted]
  );

  const siteArmed = useMemo(() => {
    if (tabInfo.restricted) return false;
    if (!settings.globalEnabled || siteWhitelisted || snoozeUntil) return false;
    if (tabInfo.engine === 'youtube') return settings.youtubeWarpEnabled;
    if (tabInfo.engine === 'spotify') return settings.spotifyGuardEnabled;
    return settings.webStealthEnabled;
  }, [settings, siteWhitelisted, snoozeUntil, tabInfo]);

  const status: TabStatus = useMemo(() => {
    if (tabInfo.restricted) return 'SYSTEM';
    if (snoozeUntil) return 'SNOOZED';
    if (!siteArmed) return 'PAUSED';
    if (tabState?.status === 'WARPING') return 'WARPING';
    if (tabState?.status === 'MUTING') return 'MUTING';
    return 'STEALTH';
  }, [siteArmed, snoozeUntil, tabInfo.restricted, tabState?.status]);

  const statusAccent =
    status === 'WARPING' || status === 'MUTING' || status === 'SNOOZED'
      ? '#F59E0B'
      : status === 'STEALTH'
        ? '#10B981'
        : '#64748B';

  const statusBg =
    status === 'WARPING' || status === 'MUTING' || status === 'SNOOZED'
      ? 'rgba(245, 158, 11, 0.12)'
      : status === 'STEALTH'
        ? 'rgba(16, 185, 129, 0.1)'
        : 'rgba(100, 116, 139, 0.14)';

  const statusBorder =
    status === 'WARPING' || status === 'MUTING' || status === 'SNOOZED'
      ? 'rgba(245, 158, 11, 0.35)'
      : status === 'STEALTH'
        ? 'rgba(16, 185, 129, 0.28)'
        : 'rgba(100, 116, 139, 0.28)';

  const customRuleCount = useMemo(() => {
    if (tabInfo.restricted) return 0;
    return settings.customSelectors[tabInfo.hostname]?.length ?? 0;
  }, [settings.customSelectors, tabInfo.hostname, tabInfo.restricted]);

  const spotifyBadge = useMemo(() => {
    if (!settings.spotifyGuardEnabled || !settings.globalEnabled) {
      return { text: 'OFF', colorClass: 'text-ink-muted' };
    }
    if (breakerTripped) {
      return { text: 'FALLBACK MUTE', colorClass: 'text-veil-amber' };
    }
    if (settings.safeMode || settings.spotifyMode === 'stealth_mute_only') {
      return { text: 'STEALTH MUTE', colorClass: 'text-ink-secondary' };
    }
    return { text: 'BLOCK + WARP', colorClass: 'text-veil-emerald' };
  }, [breakerTripped, settings.globalEnabled, settings.safeMode, settings.spotifyGuardEnabled, settings.spotifyMode]);

  const handleToggleSite = async (nextArmed: boolean) => {
    if (tabInfo.restricted) return;
    if (snoozeUntil && nextArmed) {
      await handleCancelSnooze();
    }
    if (nextArmed && !settings.globalEnabled) {
      await updateSettings({ globalEnabled: true });
    }
    if (nextArmed && tabInfo.engine === 'youtube' && !settings.youtubeWarpEnabled) {
      await updateSettings({ youtubeWarpEnabled: true });
    }
    if (nextArmed && tabInfo.engine === 'spotify' && !settings.spotifyGuardEnabled) {
      await updateSettings({ spotifyGuardEnabled: true });
    }
    if (nextArmed && tabInfo.engine === 'web' && !settings.webStealthEnabled) {
      await updateSettings({ webStealthEnabled: true });
    }
    const currentlyWhitelisted = isDomainWhitelisted(
      tabInfo.hostname,
      settings.whitelistedDomains
    );
    if ((nextArmed && currentlyWhitelisted) || (!nextArmed && !currentlyWhitelisted)) {
      const updated = await toggleDomainWhitelist(tabInfo.hostname);
      setSettings(updated);
    }
    if (!nextArmed && activeTabId !== null && hasTabsApi()) {
      await chrome.tabs.sendMessage(activeTabId, { type: 'RESTORE_PAGE' }).catch(() => {});
    }
  };

  const handleSnooze = async () => {
    if (tabInfo.restricted) return;
    const res = await safeSendMessage<VeilSettings>({
      type: 'SNOOZE_DOMAIN',
      domain: tabInfo.hostname,
      durationMs: DEFAULT_SNOOZE_MS,
    });
    if (res?.ok && res.data) {
      setSettings(res.data);
    } else {
      const until = Date.now() + DEFAULT_SNOOZE_MS;
      const updated = await updateSettings({
        snoozedDomains: { ...settings.snoozedDomains, [tabInfo.hostname]: until },
      });
      setSettings(updated);
    }
    setNowTick(Date.now());
  };

  const handleCancelSnooze = async () => {
    if (tabInfo.restricted) return;
    const res = await safeSendMessage<VeilSettings>({
      type: 'CANCEL_SNOOZE',
      domain: tabInfo.hostname,
    });
    if (res?.ok && res.data) {
      setSettings(res.data);
    } else {
      const next = { ...settings.snoozedDomains };
      delete next[tabInfo.hostname];
      setSettings(await updateSettings({ snoozedDomains: next }));
    }
  };

  const handleRestorePage = async () => {
    if (activeTabId === null || !hasTabsApi()) return;
    await chrome.tabs.sendMessage(activeTabId, { type: 'RESTORE_PAGE' }).catch(() => {});
  };

  const handleResetSiteRules = async () => {
    if (tabInfo.restricted) return;
    const res = await safeSendMessage<VeilSettings>({
      type: 'CLEAR_DOMAIN_SELECTORS',
      domain: tabInfo.hostname,
    });
    if (res?.ok && res.data) {
      setSettings(res.data);
    } else {
      setSettings(await clearDomainSelectors(tabInfo.hostname));
    }
  };

  const handleOpenDashboard = (section?: string) => {
    const target = section ? `options.html#${section}` : 'options.html';
    if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
      void chrome.tabs.create({ url: chrome.runtime.getURL(target) });
      window.close();
      return;
    }
    window.open(target, '_blank', 'noopener');
  };

  const handleLaunchPicker = async () => {
    setPickerError(null);
    if (tabInfo.restricted || activeTabId === null) return;
    if (tabInfo.engine === 'youtube' || tabInfo.engine === 'spotify') {
      setPickerError('Picker available on standard web pages');
      return;
    }
    try {
      await chrome.tabs.sendMessage(activeTabId, { type: 'START_ELEMENT_PICKER' });
      window.close();
    } catch {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: activeTabId },
          files: ['content/generic-stealth.js'],
        });
        await chrome.tabs.sendMessage(activeTabId, { type: 'START_ELEMENT_PICKER' });
        window.close();
      } catch {
        setPickerError('Reload this tab to activate picker');
      }
    }
  };

  const pickerDisabled =
    tabInfo.restricted || tabInfo.engine === 'youtube' || tabInfo.engine === 'spotify';

  const latestEvent = telemetry.logs[0] ?? null;
  const pageCount = tabState?.count ?? (hasTabsApi() ? 0 : 4);

  return (
    <div className="veil-popup-shell flex flex-col justify-between p-3.5 text-ink-primary select-none">
      <NoiseOverlay />

      <div className="relative z-10 flex flex-col gap-3">
        {/* Header Bar */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <VeilMark size="sm" statusColor={statusAccent} />
            <span
              style={{
                color: statusAccent,
                backgroundColor: statusBg,
                borderColor: statusBorder,
              }}
              className="inline-flex items-center gap-1.5 rounded border px-2 py-[2px] font-mono text-[9.5px] font-medium tracking-[0.08em]"
            >
              <motion.span
                animate={flashActive ? { scale: [1, 1.55, 1], opacity: [1, 0.7, 1] } : { scale: 1, opacity: 1 }}
                transition={{ duration: 0.35 }}
                style={{ backgroundColor: statusAccent }}
                className="h-1.5 w-1.5 rounded-full"
              />
              {status}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {settings.safeMode && (
              <span className="rounded border border-veil-amber/35 bg-veil-amber/10 px-1.5 py-[2px] font-mono text-[9px] tracking-[0.06em] text-veil-amber">
                SAFE
              </span>
            )}
            <button
              type="button"
              disabled={pickerDisabled}
              onClick={() => void handleLaunchPicker()}
              title="Element Picker"
              aria-label="Launch element picker"
              className={`flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-surface transition-colors ${
                pickerDisabled
                  ? 'cursor-not-allowed text-ink-muted opacity-45'
                  : 'text-ink-secondary hover:border-hairline-strong hover:text-ink-primary'
              }`}
            >
              <Crosshair className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => handleOpenDashboard('overview')}
              title="Full Dashboard"
              aria-label="Open full dashboard"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-surface text-ink-secondary transition-colors hover:border-hairline-strong hover:text-ink-primary"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </header>

        {/* Hero Site Control Module */}
        <motion.section
          initial={{ opacity: 0, y: 5 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="veil-card rounded-xl p-3.5"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[14.5px] font-medium tracking-[-0.01em] text-ink-primary">
                {tabInfo.restricted ? 'browser.internal' : tabInfo.hostname}
              </div>
              <div className="mt-0.5 truncate font-mono text-[9.5px] tracking-[0.06em] text-ink-secondary">
                {snoozeUntil
                  ? `RESUMES IN ${formatCountdown(snoozeUntil - nowTick)}`
                  : getEngineLabel(tabInfo.engine)}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              {!tabInfo.restricted && (
                <button
                  type="button"
                  onClick={() => void (snoozeUntil ? handleCancelSnooze() : handleSnooze())}
                  title={snoozeUntil ? 'Cancel Snooze' : 'Snooze site for 5 minutes'}
                  className={`inline-flex h-6 items-center gap-1 rounded border px-1.5 font-mono text-[9px] tracking-[0.04em] transition-colors ${
                    snoozeUntil
                      ? 'border-veil-amber/45 bg-veil-amber/12 text-veil-amber hover:bg-veil-amber/20'
                      : 'border-hairline bg-well text-ink-secondary hover:border-hairline-strong hover:text-ink-primary'
                  }`}
                >
                  <Clock className="h-3 w-3" strokeWidth={1.5} />
                  <span>{snoozeUntil ? 'RESUME' : '5M'}</span>
                </button>
              )}
              <HardwareSwitch
                checked={siteArmed}
                disabled={tabInfo.restricted}
                size="md"
                accent={status === 'WARPING' || status === 'MUTING' || status === 'SNOOZED' ? 'amber' : 'emerald'}
                ariaLabel="Toggle protection for current site"
                onChange={(next) => void handleToggleSite(next)}
              />
            </div>
          </div>

          <div className="veil-well mt-3 grid grid-cols-3 divide-x divide-white/[0.05] rounded-lg py-2">
            <div className="flex flex-col items-center px-2">
              <RollingCounter
                value={String(pageCount)}
                className="font-mono text-[14.5px] font-semibold text-ink-primary"
              />
              <span className="mt-0.5 font-mono text-[8.5px] tracking-[0.08em] text-ink-muted">
                THIS PAGE
              </span>
            </div>
            <div className="flex flex-col items-center px-2">
              <RollingCounter
                value={formatTimeSaved(telemetry.totalTimeSavedMs)}
                className="font-mono text-[14.5px] font-semibold text-ink-primary"
              />
              <span className="mt-0.5 font-mono text-[8.5px] tracking-[0.08em] text-ink-muted">
                TIME SAVED
              </span>
            </div>
            <div className="flex flex-col items-center px-2">
              <RollingCounter
                value={formatCompactNumber(telemetry.totalNeutralized)}
                className="font-mono text-[14.5px] font-semibold text-ink-primary"
              />
              <span className="mt-0.5 font-mono text-[8.5px] tracking-[0.08em] text-ink-muted">
                TOTAL
              </span>
            </div>
          </div>

          {!tabInfo.restricted && pageCount > 0 && (
            <button
              type="button"
              onClick={() => void handleRestorePage()}
              className="mt-2.5 flex h-6 w-full items-center justify-center gap-1.5 rounded border border-hairline-soft bg-well font-mono text-[9.5px] tracking-[0.06em] text-ink-secondary transition-colors hover:border-hairline-strong hover:text-ink-primary"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
              <span>RESTORE PAGE</span>
            </button>
          )}
        </motion.section>

        {/* Engine Stack */}
        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="font-mono text-[9.5px] tracking-[0.1em] text-ink-muted">
              ENGINE STACK
            </span>
            <span className="font-mono text-[9.5px] tracking-[0.06em] text-ink-muted">
              {settings.safeMode ? 'SAFE MODE' : settings.globalEnabled ? 'POST-LOAD' : 'STANDBY'}
            </span>
          </div>

          <div className="veil-card divide-y divide-white/[0.05] rounded-xl">
            <div className="flex items-center justify-between px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-well text-ink-secondary">
                  <Layers className="h-3.5 w-3.5" strokeWidth={1.5} />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-ink-primary">
                    Web Stealth Ghoster
                  </div>
                  <div className="font-mono text-[9.5px] tracking-[0.04em] text-ink-muted">
                    {settings.webStealthEnabled && settings.globalEnabled
                      ? settings.collapseWrappers && !settings.safeMode
                        ? 'ACTIVE · COLLAPSE'
                        : 'ACTIVE'
                      : 'OFF'}
                  </div>
                </div>
              </div>
              <HardwareSwitch
                checked={settings.webStealthEnabled}
                ariaLabel="Toggle Web Stealth Ghoster"
                onChange={(next) => void updateSettings({ webStealthEnabled: next })}
              />
            </div>

            <div className="flex items-center justify-between px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-well text-ink-secondary">
                  <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-ink-primary">
                    YouTube Ad Warp
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[9.5px] tracking-[0.04em]">
                    <span
                      className={
                        settings.youtubeWarpEnabled && settings.globalEnabled
                          ? 'text-veil-amber'
                          : 'text-ink-muted'
                      }
                    >
                      16X
                    </span>
                    <span className="text-ink-muted">
                      {settings.youtubeWarpEnabled && settings.globalEnabled
                        ? settings.safeMode
                          ? 'NO SEEK'
                          : 'ARMED'
                        : 'OFF'}
                    </span>
                  </div>
                </div>
              </div>
              <HardwareSwitch
                checked={settings.youtubeWarpEnabled}
                ariaLabel="Toggle YouTube Ad Warp"
                onChange={(next) => void updateSettings({ youtubeWarpEnabled: next })}
              />
            </div>

            <div className="flex items-center justify-between px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-well text-ink-secondary">
                  <Disc3 className="h-3.5 w-3.5" strokeWidth={1.5} />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-ink-primary">
                    Spotify Audio Guard
                  </div>
                  <div className={`font-mono text-[9.5px] tracking-[0.04em] ${spotifyBadge.colorClass}`}>
                    {spotifyBadge.text}
                  </div>
                </div>
              </div>
              <HardwareSwitch
                checked={settings.spotifyGuardEnabled}
                ariaLabel="Toggle Spotify Audio Guard"
                onChange={(next) => void updateSettings({ spotifyGuardEnabled: next })}
              />
            </div>
          </div>
        </section>
      </div>

      {/* Quick Actions Footer */}
      <footer className="relative z-10 flex flex-col gap-2">
        {customRuleCount > 0 && (
          <div className="veil-well flex items-center justify-between rounded-md px-2.5 py-1.5 font-mono text-[10px]">
            <span className="text-ink-secondary">
              {customRuleCount} custom {customRuleCount === 1 ? 'rule' : 'rules'} on this site
            </span>
            <button
              type="button"
              onClick={() => void handleResetSiteRules()}
              className="text-veil-amber transition-opacity hover:opacity-80"
            >
              Reset
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={pickerDisabled}
          onClick={() => void handleLaunchPicker()}
          className={`flex h-9 w-full items-center justify-center gap-2 rounded-lg border font-medium text-[12px] transition-all duration-150 ${
            pickerDisabled
              ? 'cursor-not-allowed border-hairline-soft bg-surface/60 text-ink-muted'
              : 'border-white/[0.12] bg-surface text-ink-primary shadow-machined-strong hover:border-veil-emerald/50 hover:bg-[#15181E] active:scale-[0.99]'
          }`}
        >
          <Crosshair
            className={`h-3.5 w-3.5 ${pickerDisabled ? 'text-ink-muted' : 'text-veil-emerald'}`}
            strokeWidth={1.5}
          />
          <span>Ghost Element on Page</span>
        </button>

        {pickerError ? (
          <div className="veil-well truncate rounded-md px-2.5 py-1.5 text-center font-mono text-[10px] text-veil-amber">
            {pickerError}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => handleOpenDashboard('logs')}
            className="veil-well group flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:border-hairline-strong"
          >
            <span className="truncate font-mono text-[10px] text-ink-secondary">
              {latestEvent
                ? `${formatTimestamp(latestEvent.timestamp)} · ${latestEvent.action} · ${latestEvent.detail}`
                : 'Awaiting telemetry events'}
            </span>
            <ExternalLink
              className="h-3 w-3 shrink-0 text-ink-muted transition-colors group-hover:text-ink-primary"
              strokeWidth={1.5}
            />
          </button>
        )}
      </footer>
    </div>
  );
}

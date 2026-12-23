export const REGIONAL_COVERAGE_BADGES = ['GLOBAL', 'EU', 'CIS', 'APAC', 'LATAM'] as const;

export const GLOBAL_AD_SELECTORS = [
  // Google AdSense / GAM / GPT
  'ins.adsbygoogle',
  'div[id^="div-gpt-ad"]',
  'iframe[id^="google_ads_iframe"]',
  'iframe[name^="google_ads_iframe"]',
  'div[id^="google_ads_iframe"]',
  'iframe[src*="doubleclick.net"]',
  'iframe[src*="googlesyndication.com"]',
  'iframe[src*="googleadservices.com"]',
  '[data-google-query-id]',
  '[data-ad-slot]',
  // Programmatic & Native
  '[id^="taboola-"]',
  '.trc_related_container',
  '.taboola-widget',
  '.OUTBRAIN',
  '[data-widget-id][data-ob-template]',
  'iframe[src*="taboola.com"]',
  'iframe[src*="outbrain.com"]',
  'iframe[src*="amazon-adsystem.com"]',
  'iframe[src*="criteo."]',
  'iframe[src*="adnxs.com"]',
  'iframe[src*="mgid.com"]',
  '.mv-ad-box',
  '.adthrive-ad',
  '.raptive-ad',
  '.ezoic-ad',
  'iframe[src*="media.net"]',
  '[data-ad-unit]',
  // Outstream video
  '.primis-ad-container',
  'div[id^="primis_"]',
  '.primis-player-container',
  '.connatix-container',
  '[data-cnx-spot-id]',
  '.cnx-main-container',
  '.teads-inread',
  '.teads-ui-components-label',
  '.anyclip-ad',
  '[data-anyclip-widget]',
  '.anyclip-widget-container',
] as const;

export const EUROPE_AD_SELECTORS = [
  'iframe[src*="smartadserver.com"]',
  'iframe[src*="adform.net"]',
  'iframe[src*="stroeerdigitalgroup"]',
  '[id^="stroeer_"]',
  '[class*="teads-"]',
  '[data-ad-network]',
  '[id^="onet-ad-"]',
  '.wp-ad-slot',
] as const;

export const CIS_AD_SELECTORS = [
  '[id^="yandex_rtb_"]',
  '[id^="adfox_"]',
  '[data-adfox-id]',
  '.ya-rtb-block',
  'iframe[src*="yastatic.net/pcode"]',
  'iframe[src*="adfox.ru"]',
  'iframe[src*="vk.com/rtrg"]',
  'div[class*="smi2"]',
  '[id^="MarketGid"]',
  '[class*="mgbox"]',
  'iframe[src*="adriver.ru"]',
] as const;

export const APAC_LATAM_AD_SELECTORS = [
  'iframe[src*="yads.c.yimg.jp"]',
  'div[id^="yads_"]',
  'iframe[src*="microad.jp"]',
  'iframe[src*="i-mobile.co.jp"]',
  'ins.kakao_ad_area',
  'iframe[src*="ad.naver.com"]',
  '[data-widget_id][class*="dable"]',
] as const;

export const ALL_BUILTIN_AD_SELECTORS: string[] = Array.from(
  new Set([
    ...GLOBAL_AD_SELECTORS,
    ...EUROPE_AD_SELECTORS,
    ...CIS_AD_SELECTORS,
    ...APAC_LATAM_AD_SELECTORS,
  ])
);

// Use Unicode property boundaries so Cyrillic, accented Latin, and CJK labels strip accurately.
export const GLOBAL_AD_LABEL_RE =
  /(?<![\p{L}\p{N}])(?:advertisement|sponsored|promoted|ads|ad|реклама|объявление|anzeige|werbung|publicité|sponsorisé|anuncio|publicidad|patrocinado|anúncio|pubblicità|reklama|advertentie|sponsorlu|pr)(?![\p{L}\p{N}])|広告|スポンサー|광고/giu;

export const ANTI_ADBLOCK_WALL_SELECTORS = [
  'div[role="dialog"]',
  '.fc-ab-root',
  '.admiral-modal',
  '[class*="admiral" i]',
  'div[id^="sp_message_container_"]',
  '.sp_message_container',
  '.tp-modal',
  '.tp-backdrop',
  '[id*="adblock" i]',
].join(', ');

export const STRICT_WALL_VENDOR_TOKENS = ['fc-ab-root', 'admiral'] as const;

export const ANTI_ADBLOCK_WALL_PHRASES = [
  'adblock',
  'ad-block',
  'ad blocker',
  'disable your ad',
  'whitelist this site',
  'turn off your ad',
  'allow ads',
  'блокировщик рекламы',
  'отключите adblock',
  'отключите блокировщик',
  'werbeblocker',
  'bloqueur de publicité',
  'bloqueador de anuncios',
  'bloqueador de anúncios',
] as const;

// Seasonal festive effects configuration and preference helpers

export const FESTIVE_STORAGE_KEY = 'festive_effects_enabled';
export const FESTIVE_MODE_STORAGE_KEY = 'festive_effects_mode';
export const FESTIVE_INTENSITY_STORAGE_KEY = 'festive_effects_intensity';
export const FESTIVE_CHANGE_EVENT = 'festive-effects-changed';
export const FESTIVE_BURST_EVENT = 'festive-effect-burst';
export const FESTIVE_BLIZZARD_EVENT = FESTIVE_BURST_EVENT;
export const DEFAULT_FESTIVE_INTENSITY = 50;

/**
 * Ordered list of seasonal effects. The first rule whose `match(date)` returns true
 * becomes the active effect for that date in Auto mode.
 */
export const SEASONAL_EFFECTS = [
  {
    id: 'fireworks',
    name: "New Year's Fireworks",
    description: 'Subtle celebratory firework bursts for the New Year (Jan 1–5).',
    match: (date) => date.getMonth() === 0 && date.getDate() <= 5,
  },
  {
    id: 'hearts',
    name: 'February Hearts',
    description: 'Gentle floating hearts throughout February.',
    match: (date) => date.getMonth() === 1,
  },
  {
    id: 'blossoms',
    name: 'Spring Cherry Blossoms',
    description: 'Drifting cherry blossom petals throughout April.',
    match: (date) => date.getMonth() === 3,
  },
  {
    id: 'pumpkins',
    name: 'Halloween Pumpkins',
    description: 'Festive floating pumpkins throughout October.',
    match: (date) => date.getMonth() === 9,
  },
  {
    id: 'leaves',
    name: 'Autumn Leaves',
    description: 'Warm falling autumn leaves throughout November.',
    match: (date) => date.getMonth() === 10,
  },
  {
    id: 'snow',
    name: 'December Snowfall',
    description: 'Gentle falling snow overlay throughout December.',
    match: (date) => date.getMonth() === 11,
  },
];

const isValidEffectId = (id) => SEASONAL_EFFECTS.some((effect) => effect.id === id);

/**
 * Returns the scheduled seasonal effect config for the given date, or null if none applies.
 */
export function getActiveFestiveEffect(date = new Date()) {
  return SEASONAL_EFFECTS.find((effect) => effect.match(date)) || null;
}

/**
 * Returns the stored festive effects mode: 'auto', 'off', or a specific effect ID.
 * Defaults to 'auto'.
 */
export function getFestiveEffectsMode() {
  try {
    const storedMode = localStorage.getItem(FESTIVE_MODE_STORAGE_KEY);
    if (storedMode === 'auto' || storedMode === 'off' || isValidEffectId(storedMode)) {
      return storedMode;
    }
    if (localStorage.getItem(FESTIVE_STORAGE_KEY) === 'false') {
      return 'off';
    }
  } catch {
    // Ignore storage errors (e.g. private browsing restrictions)
  }
  return 'auto';
}

/**
 * Persists the festive effects mode ('auto', 'off', or a specific effect ID)
 * and notifies mounted listeners.
 */
export function setFestiveEffectsMode(mode) {
  const nextMode =
    mode === 'off' || mode === 'auto' || isValidEffectId(mode) ? mode : 'auto';
  try {
    localStorage.setItem(FESTIVE_MODE_STORAGE_KEY, nextMode);
    localStorage.setItem(FESTIVE_STORAGE_KEY, String(nextMode !== 'off'));
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(FESTIVE_CHANGE_EVENT, {
        detail: { mode: nextMode, intensity: getFestiveEffectsIntensity() },
      })
    );
  }
}

const clampIntensity = (value) => {
  const parsed = Number(value);
  if (Number.isNaN(parsed)) return DEFAULT_FESTIVE_INTENSITY;
  return Math.min(100, Math.max(10, Math.round(parsed)));
};

/**
 * Returns the stored festive effects intensity percentage (10-100, default 50).
 */
export function getFestiveEffectsIntensity() {
  try {
    const raw = localStorage.getItem(FESTIVE_INTENSITY_STORAGE_KEY);
    if (raw !== null) {
      return clampIntensity(raw);
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_FESTIVE_INTENSITY;
}

/**
 * Persists the festive effects intensity percentage (10-100) and notifies listeners.
 */
export function setFestiveEffectsIntensity(intensity) {
  const nextIntensity = clampIntensity(intensity);
  try {
    localStorage.setItem(FESTIVE_INTENSITY_STORAGE_KEY, String(nextIntensity));
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(FESTIVE_CHANGE_EVENT, {
        detail: { mode: getFestiveEffectsMode(), intensity: nextIntensity },
      })
    );
  }
}

/**
 * Resolves which festive effect should currently render for the given mode and date.
 */
export function resolveActiveFestiveEffect(mode = getFestiveEffectsMode(), date = new Date()) {
  if (mode === 'off') return null;
  if (mode === 'auto') return getActiveFestiveEffect(date);
  return SEASONAL_EFFECTS.find((effect) => effect.id === mode) || null;
}

export function isFestiveEffectsEnabled() {
  return getFestiveEffectsMode() !== 'off';
}

export function setFestiveEffectsEnabled(enabled) {
  setFestiveEffectsMode(enabled ? 'auto' : 'off');
}

/**
 * Triggers a temporary burst for the active festive effect (e.g. from device shake).
 */
export function triggerFestiveBurst() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FESTIVE_BURST_EVENT));
  }
}

export const triggerSnowBlizzard = triggerFestiveBurst;

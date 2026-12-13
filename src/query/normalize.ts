/**
 * Defaults for Model fields that older models (v0.1 model.json) or partial analyzer output lack.
 * Pure: shared by src/store (load) and ModelIndex (construction).
 */
import type { Model } from '../model/types.js';

/** Fill missing v0.2 / optional array fields. Returns the same object when nothing is missing, else a shallow copy. */
export function withModelDefaults(m: Model): Model {
  const raw = m as Partial<Model>;
  if (
    Array.isArray(raw.issues) &&
    !!raw.typecheck &&
    typeof raw.typecheck === 'object' &&
    typeof raw.dependenciesInstalled === 'boolean' &&
    Array.isArray(raw.diagnostics) &&
    Array.isArray(raw.tsconfigs)
  ) {
    return m;
  }
  return normalizeModelInPlace({ ...m });
}

/** Same defaults, mutating `m` (for freshly parsed objects). */
export function normalizeModelInPlace(m: Model): Model {
  const raw = m as Partial<Model>;
  if (!Array.isArray(raw.diagnostics)) m.diagnostics = [];
  if (!Array.isArray(raw.tsconfigs)) m.tsconfigs = [];
  if (!Array.isArray(raw.issues)) m.issues = [];
  if (!raw.typecheck || typeof raw.typecheck !== 'object') m.typecheck = { enabled: false };
  if (typeof raw.dependenciesInstalled !== 'boolean') m.dependenciesInstalled = true;
  return m;
}

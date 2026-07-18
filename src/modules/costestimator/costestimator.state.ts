// src/modules/costestimator/costestimator.state.ts
import { Injectable } from '@nitrostack/core';
import type { CostEstimateResult, LocationInfo, LiveRates } from './costestimator.types.js';

/**
 * In-memory cache for the most recent cost estimate and geocode result.
 *
 * Caching the geocode + live rates avoids redundant API calls when the user
 * tweaks a single parameter (e.g. changes quality tier). Rates are considered
 * stale after CACHE_TTL_MS and will be re-fetched automatically.
 */
export interface SessionEstimateState {
  latestEstimate: CostEstimateResult | null;
  cachedLocation: LocationInfo | null;
  cachedRates: LiveRates | null;
  ratesFetchedAt: number | null;
}

@Injectable()
export class CostEstimatorState {
  /** How long (ms) to keep a cached rate set before re-fetching. 30 minutes. */
  private static readonly CACHE_TTL_MS = 30 * 60 * 1_000;

  private readonly sessions = new Map<string, SessionEstimateState>();
  private activePlanId = 'default';

  private getSession(planId?: string): SessionEstimateState {
    const key = planId || this.activePlanId;
    let s = this.sessions.get(key);
    if (!s) {
      s = {
        latestEstimate: null,
        cachedLocation: null,
        cachedRates: null,
        ratesFetchedAt: null
      };
      this.sessions.set(key, s);
    }
    return s;
  }

  // ── Estimate ──────────────────────────────────────────────────────────────

  setEstimate(estimate: CostEstimateResult, planId?: string): void {
    const key = planId || estimate.planId || 'default';
    this.activePlanId = key;
    this.getSession(key).latestEstimate = estimate;
  }

  getEstimate(planId?: string): CostEstimateResult | null {
    return this.getSession(planId).latestEstimate;
  }

  hasEstimate(planId?: string): boolean {
    return this.getSession(planId).latestEstimate !== null;
  }

  // ── Location (geocode cache) ──────────────────────────────────────────────

  setLocation(loc: LocationInfo, planId?: string): void {
    this.getSession(planId).cachedLocation = loc;
  }

  getLocation(planId?: string): LocationInfo | null {
    return this.getSession(planId).cachedLocation;
  }

  /**
   * Returns true if the cached location query matches (case-insensitive),
   * so we skip a repeat geocode call.
   */
  locationMatches(query: string, planId?: string): boolean {
    const s = this.getSession(planId);
    return (
      s.cachedLocation !== null &&
      s.cachedLocation.query.toLowerCase() === query.toLowerCase()
    );
  }

  // ── Live rates (TTL cache) ────────────────────────────────────────────────

  setRates(rates: LiveRates, planId?: string): void {
    const s = this.getSession(planId);
    s.cachedRates = rates;
    s.ratesFetchedAt = Date.now();
  }

  /**
   * Returns cached rates if they are still fresh; null otherwise.
   * Rates are keyed by location query — if the location changes the caller
   * must call setRates() again.
   */
  getRatesIfFresh(planId?: string): LiveRates | null {
    const s = this.getSession(planId);
    if (!s.cachedRates || !s.ratesFetchedAt) return null;
    if (Date.now() - s.ratesFetchedAt > CostEstimatorState.CACHE_TTL_MS) return null;
    return s.cachedRates;
  }

  clearRates(planId?: string): void {
    const s = this.getSession(planId);
    s.cachedRates = null;
    s.ratesFetchedAt = null;
  }
}

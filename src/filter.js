// filter.js
// Decides whether a context object is "actionable" — i.e. worth spending a
// Claude call on — and whether we should rate-limit. Returns a decision plus
// the trigger reasons so the commentary prompt can use them.

class ActionabilityFilter {
  constructor(filterConfig) {
    this.cfg = filterConfig;
    this._zoneCooldownUntil = new Map();   // zoneId -> epochMs
    this._globalCooldownUntil = 0;
    this._lastFireTags = new Set();
    // ORB: one signal per direction per session. Cooldown lasts 8 hours from
    // the first fire — well past the 11:00 CT window. Confirmation events
    // (isConfirmation: true) are always allowed and never set the cooldown.
    this._orbLongCooldownUntil  = 0;
    this._orbShortCooldownUntil = 0;
  }

  evaluate(ctx, nowMs = Date.now()) {
    if (!ctx) return { fire: false, reasons: [] };

    const reasons = [];

    // Notable single/pair/triple pattern
    if (this.cfg.fireOn.notablePatterns && ctx.notable) {
      const notable = ctx.classification.tags.filter((t) => true);
      reasons.push({ kind: "pattern", tags: notable });
    }

    // Zone interactions: rejections, breakouts, breakdowns
    if (this.cfg.fireOn.zoneInteractions) {
      for (const zs of ctx.zones) {
        if (["rejected_top", "rejected_bottom", "broke_up", "broke_down"].includes(zs.interaction)) {
          // Per-zone cooldown
          const until = this._zoneCooldownUntil.get(zs.zone.id) || 0;
          if (nowMs >= until) {
            reasons.push({ kind: "zone", zoneId: zs.zone.id, label: zs.zone.label, interaction: zs.interaction });
          }
        }
      }
    }

    // Trend / MA events
    if (this.cfg.fireOn.trendOrMaEvents && ctx.maEvents && ctx.maEvents.length > 0) {
      reasons.push({ kind: "ma", events: ctx.maEvents.map((e) => e.type) });
    }

    // ORB signal path
    if (ctx.orbSignal && ctx.orbSignal.active) {
      const sig = ctx.orbSignal;
      const isConf = !!sig.isConfirmation;
      const cooldownUntil = sig.direction === 'long'
        ? this._orbLongCooldownUntil
        : this._orbShortCooldownUntil;
      // Confirmation events are exempt from cooldown; breakout events are not.
      if (isConf || nowMs >= cooldownUntil) {
        reasons.push({
          kind: isConf ? 'orb_breakout_confirmed' : 'orb_breakout',
          direction: sig.direction,
          isConfirmation: isConf,
          closePrice: sig.closePrice,
          entry: sig.entry,
          stop: sig.stop,
          target: sig.target,
          reason: sig.reason,
        });
      }
    }

    // "Every candle if actionable" — proximity to a zone counts as actionable
    if (this.cfg.fireOn.everyCandleIfActionable && reasons.length === 0) {
      const near = ctx.nearestZone;
      if (near && near.distance <= (this.cfg.zoneProximityTicks || 4) * 0.25) {
        reasons.push({ kind: "near-zone", zoneId: near.zone.id, label: near.zone.label });
      }
    }

    if (reasons.length === 0) return { fire: false, reasons };

    // Global cooldown
    if (nowMs < this._globalCooldownUntil) {
      return { fire: false, reasons, suppressedBy: "global-cooldown" };
    }

    return { fire: true, reasons };
  }

  noteFired(ctx, reasons, nowMs = Date.now()) {
    const cd = (this.cfg.globalCooldownSec || 0) * 1000;
    this._globalCooldownUntil = nowMs + cd;
    const zoneCd = (this.cfg.perZoneCooldownSec || 0) * 1000;
    if (zoneCd > 0 && ctx.zones) {
      for (const zs of ctx.zones) {
        if (zs.interaction !== "none") {
          this._zoneCooldownUntil.set(zs.zone.id, nowMs + zoneCd);
        }
      }
    }
    // Set ORB per-direction cooldown for non-confirmation breakout fires.
    if (reasons) {
      for (const r of reasons) {
        if (r.kind === 'orb_breakout' && !r.isConfirmation) {
          const orbCd = 8 * 3600 * 1000; // 8 hours — past any trading window
          if (r.direction === 'long')  this._orbLongCooldownUntil  = nowMs + orbCd;
          if (r.direction === 'short') this._orbShortCooldownUntil = nowMs + orbCd;
        }
      }
    }
  }
}

module.exports = { ActionabilityFilter };

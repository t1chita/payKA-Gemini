/**
 * payKA — rough-notation Annotation Controllers
 *
 * Manages annotate() & annotationGroup() lifecycles cleanly across view renders.
 * Always calls hide()/remove() on previous annotations before mounting new ones
 * so there are zero duplicate SVG overlays or memory leaks.
 */

import { annotate, annotationGroup } from 'https://unpkg.com/rough-notation?module';
import { playMarkerDraw } from './soundFX.js';

let activeAnnotations = [];
let activeGroups = [];
let resizeTimer = null;

/**
 * Safely hides and removes all active rough-notation overlays.
 */
export function clearAnnotations() {
  activeGroups.forEach((g) => {
    try {
      g.hide();
    } catch {}
  });
  activeAnnotations.forEach((a) => {
    try {
      a.hide();
      a.remove();
    } catch {}
  });
  activeGroups = [];
  activeAnnotations = [];

  // Defensive cleanup of any orphan rough-notation SVGs in document.body
  document.querySelectorAll('svg.rough-notation').forEach((node) => node.remove());
}

/**
 * Re-draws active annotations cleanly (hide -> show) after viewport resize.
 */
export function redrawActiveAnnotations() {
  if (!activeAnnotations.length) return;
  activeAnnotations.forEach((a) => {
    try {
      a.hide();
      a.show();
    } catch {}
  });
}

window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    redrawActiveAnnotations();
  }, 160);
});

/**
 * Hero Headline Annotations:
 * - Coral crossed-off (#DC2626) across "not $99/month"
 * - Warm yellow highlight (#FFF3B0) behind "Pay $0.10 per verified answer"
 * - Mint underline (#0D9488) under "CoinGecko onchain intelligence"
 */
export function annotateHero(root) {
  clearAnnotations();
  const crossedEl = root.querySelector('[data-annotate="hero-crossed"]');
  const highlightEl = root.querySelector('[data-annotate="hero-highlight"]');
  const underlineEl = root.querySelector('[data-annotate="hero-underline"]');

  const list = [];
  if (crossedEl) {
    list.push(
      annotate(crossedEl, {
        type: 'crossed-off',
        color: '#DC2626',
        strokeWidth: 2.6,
        animationDuration: 520,
      })
    );
  }
  if (highlightEl) {
    list.push(
      annotate(highlightEl, {
        type: 'highlight',
        color: '#FFF3B0',
        multiline: true,
        iterations: 2,
        animationDuration: 580,
      })
    );
  }
  if (underlineEl) {
    list.push(
      annotate(underlineEl, {
        type: 'underline',
        color: '#0D9488',
        strokeWidth: 2.5,
        padding: 3,
        animationDuration: 500,
      })
    );
  }

  if (list.length) {
    activeAnnotations = list;
    const grp = annotationGroup(list);
    activeGroups = [grp];
    requestAnimationFrame(() => {
      grp.show();
    });
  }
}

/**
 * Unlocked Report (200 OK) Annotations:
 * - Mint circle (#0D9488) around safety score badge
 * - Mint highlight (#D8F8E8) behind Liquidity & Top 10 Holders values
 * - Ink bracket around the 3-bullet Executive Memo
 */
export function annotateUnlockedReport(root) {
  clearAnnotations();
  const scoreEl = root.querySelector('[data-annotate="report-score"]');
  const liqEl = root.querySelector('[data-annotate="metric-liquidity"]');
  const holdersEl = root.querySelector('[data-annotate="metric-holders"]');
  const memoEl = root.querySelector('[data-annotate="report-memo"]');

  const list = [];
  if (scoreEl) {
    list.push(
      annotate(scoreEl, {
        type: 'circle',
        color: '#0D9488',
        strokeWidth: 2.2,
        padding: [4, 10],
        animationDuration: 480,
      })
    );
  }
  if (liqEl) {
    list.push(
      annotate(liqEl, {
        type: 'highlight',
        color: '#D8F8E8',
        iterations: 1,
        animationDuration: 420,
      })
    );
  }
  if (holdersEl) {
    list.push(
      annotate(holdersEl, {
        type: 'highlight',
        color: '#D8F8E8',
        iterations: 1,
        animationDuration: 420,
      })
    );
  }
  if (memoEl) {
    list.push(
      annotate(memoEl, {
        type: 'bracket',
        brackets: ['left', 'right'],
        color: '#1A1A1A',
        strokeWidth: 2,
        padding: 8,
        animationDuration: 460,
      })
    );
  }

  if (list.length) {
    activeAnnotations = list;
    const grp = annotationGroup(list);
    activeGroups = [grp];
    requestAnimationFrame(() => {
      playMarkerDraw();
      grp.show();
    });
  }
}

/**
 * Paywall & Guardrail Annotations:
 * - Coral underline (#DC2626) under "HTTP 402 PAYMENT REQUIRED"
 * - Amber box (#D97706) around spend-cap warning callouts
 */
export function annotatePaywallAndGuardrails(root) {
  clearAnnotations();
  const paywallEl = root.querySelector('[data-annotate="http-402"]');
  const capWarnEls = root.querySelectorAll('[data-annotate="cap-warning"]');

  const list = [];
  if (paywallEl) {
    list.push(
      annotate(paywallEl, {
        type: 'underline',
        color: '#DC2626',
        strokeWidth: 2.4,
        padding: 3,
        animationDuration: 450,
      })
    );
  }
  capWarnEls.forEach((el) => {
    list.push(
      annotate(el, {
        type: 'box',
        color: '#D97706',
        strokeWidth: 2,
        padding: 6,
        animationDuration: 450,
      })
    );
  });

  if (list.length) {
    activeAnnotations = list;
    const grp = annotationGroup(list);
    activeGroups = [grp];
    requestAnimationFrame(() => {
      grp.show();
    });
  }
}

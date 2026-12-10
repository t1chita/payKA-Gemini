/**
 * payKA — Rough.js Procedural Sketchy SVG Graphics
 *
 * Generates hand-drawn SVGs for:
 * - Header vending-coin logo icon
 * - Safety Score Gauge (82 / 100 LOW RISK) with hachure arc fill
 * - 7-Day CoinGecko Sparklines (linearPath + hachure polygon fill)
 * - Hero Vending Machine Coin Slot (cross-hatch rectangle) & Gold Coin
 * - Protocol Inspector Flow Arrows (402 -> Solana Tx -> 200 OK)
 * - 9 Procedural 20x20 Sketchy SVG Icons (coin, lock, unlock, shield, chart, bolt, robot, copy, warning)
 */

import rough from 'https://unpkg.com/roughjs@latest/bundled/rough.esm.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function clearSvg(svgEl) {
  if (!svgEl) return;
  while (svgEl.firstChild) {
    svgEl.removeChild(svgEl.firstChild);
  }
}

function addSvgText(svgEl, text, x, y, attrs = {}) {
  const el = document.createElementNS(SVG_NS, 'text');
  el.setAttribute('x', String(x));
  el.setAttribute('y', String(y));
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
  el.textContent = text;
  svgEl.appendChild(el);
  return el;
}

/**
 * Header Logo: Rough.js vending coin SVG icon
 */
export function drawHeaderLogoCoin(svgEl) {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);

  svgEl.appendChild(
    rc.circle(18, 18, 30, {
      fill: '#FFD166',
      fillStyle: 'hachure',
      hachureAngle: -41,
      hachureGap: 3.5,
      stroke: '#1A1A1A',
      strokeWidth: 2,
      roughness: 1.4,
    })
  );

  svgEl.appendChild(
    rc.circle(18, 18, 21, {
      stroke: '#1A1A1A',
      strokeWidth: 1.2,
      roughness: 1.1,
    })
  );

  addSvgText(svgEl, '$', 18, 23, {
    'text-anchor': 'middle',
    'font-family': 'JetBrains Mono, monospace',
    'font-size': '14',
    'font-weight': '700',
    fill: '#1A1A1A',
  });
}

/**
 * Safety Score Gauge (e.g., 82 / 100 LOW RISK) with mint/gold/coral hachure progress arc
 */
export function drawSafetyGauge(svgEl, score = 82, riskLabel = 'LOW RISK', riskTone = 'mint') {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);

  const cx = 110;
  const cy = 104;
  const outerR = 78;
  const innerR = 54;
  const clamped = Math.max(5, Math.min(100, Number(score)));

  const fillMap = {
    mint: '#14F195',
    gold: '#FFD166',
    coral: '#FCA5A5',
  };
  const accentMap = {
    mint: '#0D9488',
    gold: '#D97706',
    coral: '#DC2626',
  };

  const arcFill = fillMap[riskTone] || '#14F195';
  const accentColor = accentMap[riskTone] || '#0D9488';

  // Background sketchy gauge ring (semi-circle track from 180deg to 360deg, extended 220deg arc)
  svgEl.appendChild(
    rc.circle(cx, cy, outerR * 2, {
      stroke: '#1A1A1A',
      strokeWidth: 2,
      roughness: 1.35,
      fill: '#FAF8F5',
      fillStyle: 'solid',
    })
  );

  // Build wedge polygon path representing the score percentage (clockwise from -90deg top)
  const startAngle = -Math.PI / 2;
  const sweep = (clamped / 100) * Math.PI * 2;
  const steps = 28;
  const points = [];

  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (sweep * i) / steps;
    points.push([cx + Math.cos(a) * outerR, cy + Math.sin(a) * outerR]);
  }
  for (let i = steps; i >= 0; i--) {
    const a = startAngle + (sweep * i) / steps;
    points.push([cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR]);
  }

  svgEl.appendChild(
    rc.polygon(points, {
      fill: arcFill,
      fillStyle: 'hachure',
      hachureGap: 5,
      hachureAngle: -38,
      stroke: accentColor,
      strokeWidth: 1.8,
      roughness: 1.2,
    })
  );

  // Inner crisp cream circle
  svgEl.appendChild(
    rc.circle(cx, cy, innerR * 2, {
      fill: '#FFFFFF',
      fillStyle: 'solid',
      stroke: '#1A1A1A',
      strokeWidth: 2,
      roughness: 1.2,
    })
  );

  addSvgText(svgEl, `${clamped}`, cx, cy + 4, {
    'text-anchor': 'middle',
    'font-family': 'JetBrains Mono, monospace',
    'font-size': '32',
    'font-weight': '700',
    fill: '#1A1A1A',
  });

  addSvgText(svgEl, '/ 100', cx, cy + 22, {
    'text-anchor': 'middle',
    'font-family': 'JetBrains Mono, monospace',
    'font-size': '12',
    'font-weight': '700',
    fill: '#52525B',
  });

  addSvgText(svgEl, riskLabel, cx, cy + 38, {
    'text-anchor': 'middle',
    'font-family': 'Inter, sans-serif',
    'font-size': '10.5',
    'font-weight': '700',
    fill: accentColor,
  });
}

/**
 * 7-Day CoinGecko Sparkline: Rough.js linearPath + hachure polygon fill
 */
export function drawSparkline(svgEl, values = [], strokeColor = '#0D9488', fillColor = '#D8F8E8') {
  if (!svgEl) return;
  clearSvg(svgEl);
  if (!Array.isArray(values) || values.length < 2) {
    addSvgText(svgEl, 'Live snapshot (no series)', 110, 30, {
      'text-anchor': 'middle',
      'font-family': 'JetBrains Mono, monospace',
      'font-size': '10',
      fill: '#71717A',
    });
    return;
  }
  const rc = rough.svg(svgEl);

  const w = 220;
  const h = 52;
  const padX = 6;
  const padY = 8;

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;

  const pts = values.map((v, idx) => {
    const x = padX + (idx / Math.max(1, values.length - 1)) * (w - padX * 2);
    const y = h - padY - ((v - min) / range) * (h - padY * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  // Closed polygon under sparkline for hachure fill
  const areaPts = [...pts, [pts[pts.length - 1][0], h - 3], [pts[0][0], h - 3]];
  svgEl.appendChild(
    rc.polygon(areaPts, {
      fill: fillColor,
      fillStyle: 'hachure',
      hachureGap: 4.5,
      hachureAngle: -45,
      stroke: 'none',
      roughness: 0.9,
    })
  );

  // Hand-drawn sparkline path
  svgEl.appendChild(
    rc.linearPath(pts, {
      stroke: strokeColor,
      strokeWidth: 2.2,
      roughness: 1.1,
    })
  );

  // Highlight final data dot
  const last = pts[pts.length - 1];
  svgEl.appendChild(
    rc.circle(last[0], last[1], 7, {
      fill: strokeColor,
      fillStyle: 'solid',
      stroke: '#1A1A1A',
      strokeWidth: 1.3,
      roughness: 0.8,
    })
  );
}

/**
 * Hero Vending Machine Coin Slot (rc.rectangle cross-hatch)
 */
export function drawCoinSlot(svgEl) {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);

  // Outer vending plate
  svgEl.appendChild(
    rc.rectangle(8, 22, 94, 62, {
      fill: '#F3EFE8',
      fillStyle: 'cross-hatch',
      hachureGap: 6,
      stroke: '#1A1A1A',
      strokeWidth: 2,
      roughness: 1.3,
    })
  );

  // Inner dark coin slit
  svgEl.appendChild(
    rc.rectangle(26, 46, 58, 13, {
      fill: '#1A1A1A',
      fillStyle: 'solid',
      stroke: '#1A1A1A',
      strokeWidth: 1.6,
      roughness: 0.9,
    })
  );

  addSvgText(svgEl, 'INSERT USDC', 55, 75, {
    'text-anchor': 'middle',
    'font-family': 'JetBrains Mono, monospace',
    'font-size': '9.5',
    'font-weight': '700',
    fill: '#1A1A1A',
  });
}

/**
 * Animated Gold Rough.js Coin (#FFD166) that drops into the slot
 */
export function drawGoldCoin(svgEl, label = '25¢') {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);

  svgEl.appendChild(
    rc.circle(22, 22, 36, {
      fill: '#FFD166',
      fillStyle: 'hachure',
      hachureGap: 3,
      stroke: '#1A1A1A',
      strokeWidth: 2,
      roughness: 1.2,
    })
  );

  addSvgText(svgEl, label, 22, 26, {
    'text-anchor': 'middle',
    'font-family': 'JetBrains Mono, monospace',
    'font-size': '10.5',
    'font-weight': '700',
    fill: '#1A1A1A',
  });
}

/**
 * Protocol Inspector Flow Arrow connecting 402 -> Solana Tx -> 200 OK
 */
export function drawProtocolArrow(svgEl, stroke = '#1A1A1A') {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);

  svgEl.appendChild(
    rc.line(4, 24, 38, 24, {
      stroke,
      strokeWidth: 2.2,
      roughness: 1.2,
    })
  );
  svgEl.appendChild(
    rc.path('M 30 15 L 40 24 L 30 33', {
      stroke,
      strokeWidth: 2.2,
      roughness: 1.1,
    })
  );
}

/**
 * Procedural 20x20 Sketchy SVG Icons:
 * coin, lock, unlock, shield, chart, bolt, robot, copy, warning
 */
export function drawSketchIcon(svgEl, name, color = '#1A1A1A') {
  if (!svgEl) return;
  clearSvg(svgEl);
  const rc = rough.svg(svgEl);
  const opts = { stroke: color, strokeWidth: 1.6, roughness: 1.15 };

  switch (name) {
    case 'coin':
      svgEl.appendChild(rc.circle(10, 10, 15, { ...opts, fill: '#FFD166', fillStyle: 'solid' }));
      addSvgText(svgEl, '$', 10, 13.5, {
        'text-anchor': 'middle',
        'font-family': 'JetBrains Mono, monospace',
        'font-size': '10',
        'font-weight': '700',
        fill: '#1A1A1A',
      });
      break;
    case 'lock':
      svgEl.appendChild(rc.rectangle(4, 9, 12, 9, { ...opts, fill: '#FFE3E3', fillStyle: 'solid' }));
      svgEl.appendChild(rc.path('M 6.5 9 V 6 A 3.5 3.5 0 0 1 13.5 6 V 9', opts));
      break;
    case 'unlock':
      svgEl.appendChild(rc.rectangle(4, 9, 12, 9, { ...opts, fill: '#D8F8E8', fillStyle: 'solid' }));
      svgEl.appendChild(rc.path('M 6.5 9 V 5.5 A 3.5 3.5 0 0 1 13.5 4.5', opts));
      break;
    case 'shield':
      svgEl.appendChild(
        rc.path('M 10 2 L 17 5 V 10 C 17 14 14 17 10 18.5 C 6 17 3 14 3 10 V 5 Z', {
          ...opts,
          fill: '#D8F8E8',
          fillStyle: 'hachure',
          hachureGap: 3,
        })
      );
      break;
    case 'chart':
      svgEl.appendChild(rc.line(3, 17, 17, 17, opts));
      svgEl.appendChild(rc.linearPath([[3, 14], [7, 10], [11, 12], [17, 4]], { ...opts, stroke: '#0D9488' }));
      break;
    case 'bolt':
      svgEl.appendChild(
        rc.polygon(
          [[11, 2], [4, 11], [9.5, 11], [8.5, 18], [16, 8.5], [10.5, 8.5]],
          { ...opts, fill: '#FFD166', fillStyle: 'solid' }
        )
      );
      break;
    case 'robot':
      svgEl.appendChild(rc.rectangle(4, 6, 12, 10, { ...opts, fill: '#FFF3B0', fillStyle: 'solid' }));
      svgEl.appendChild(rc.line(10, 2, 10, 6, opts));
      svgEl.appendChild(rc.circle(8, 10, 2, { ...opts, fill: '#1A1A1A', fillStyle: 'solid' }));
      svgEl.appendChild(rc.circle(12, 10, 2, { ...opts, fill: '#1A1A1A', fillStyle: 'solid' }));
      svgEl.appendChild(rc.line(7, 13.5, 13, 13.5, opts));
      break;
    case 'copy':
      svgEl.appendChild(rc.rectangle(7, 6, 10, 11, { ...opts, fill: '#FFFFFF', fillStyle: 'solid' }));
      svgEl.appendChild(rc.rectangle(3, 3, 10, 11, opts));
      break;
    case 'warning':
      svgEl.appendChild(
        rc.polygon([[10, 2], [18, 17], [2, 17]], {
          ...opts,
          fill: '#FFF3B0',
          fillStyle: 'solid',
        })
      );
      svgEl.appendChild(rc.line(10, 7.5, 10, 12.5, opts));
      svgEl.appendChild(rc.circle(10, 14.8, 1.4, { ...opts, fill: color, fillStyle: 'solid' }));
      break;
    default:
      svgEl.appendChild(rc.circle(10, 10, 12, opts));
  }
}

/**
 * Hydrates all `<svg data-sketch-icon="...">` placeholders within a container.
 */
export function hydrateSketchIcons(container = document) {
  const nodes = container.querySelectorAll('svg[data-sketch-icon]');
  nodes.forEach((svg) => {
    const iconName = svg.getAttribute('data-sketch-icon');
    const color = svg.getAttribute('data-icon-color') || '#1A1A1A';
    drawSketchIcon(svg, iconName, color);
  });
}

/**
 * High-DPI HTML5 Canvas Interactive Charts (Clean Scientific White Theme)
 * - Smooth KDE Area/Line Density Curves + Rug Ticks + Value Indicator Dot
 * - Spatial Projection + 2D Gaussian KDE + Contours
 * - 3D Spot-to-Spot Dashed Measurement Overlay synced to Mol* Camera
 * - Same-Axis Overlaid Comparison Density Charts
 * - Residue-by-Residue Backbone RMSF Line Chart
 */
(function (global) {
  'use strict';

  function setupCanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(160, Math.floor(rect.width));
    const h = Math.max(64, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function norm3(v) { return Math.hypot(v[0], v[1], v[2]); }
  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross3(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  /**
   * Honest 3D opening angle (0° to 180°) between Arm A and Arm B at the hinge S-S midpoint:
   * angle(CDR_A - M, CDR_B - M), where M = (SG_A + SG_B) / 2.
   */
  function computeBinderAngle(cdrA, sgA, sgB, cdrB) {
    const mid = [(sgA[0] + sgB[0]) / 2, (sgA[1] + sgB[1]) / 2, (sgA[2] + sgB[2]) / 2];
    const va = sub3(cdrA, mid);
    const vb = sub3(cdrB, mid);
    const la = norm3(va);
    const lb = norm3(vb);
    if (la < 1e-8 || lb < 1e-8) return null;
    const cosT = Math.max(-1, Math.min(1, dot3(va, vb) / (la * lb)));
    return (Math.acos(cosT) * 180) / Math.PI;
  }

  function localToWorld(loc, origin, basis) {
    return [
      origin[0] + basis[0][0] * loc[0] + basis[0][1] * loc[1] + basis[0][2] * loc[2],
      origin[1] + basis[1][0] * loc[0] + basis[1][1] * loc[1] + basis[1][2] * loc[2],
      origin[2] + basis[2][0] * loc[0] + basis[2][1] * loc[1] + basis[2][2] * loc[2],
    ];
  }

  function computeModelMetrics(model, sgLocal, cdrMode) {
    const c = model.centers[cdrMode] || model.centers.all;
    const a = c[0];
    const b = c[1];
    const sgA = sgLocal[0];
    const sgB = sgLocal[1];
    return {
      a,
      b,
      sgA,
      sgB,
      pairDist: norm3(sub3(b, a)),
      armA: norm3(sub3(a, sgA)),
      armB: norm3(sub3(b, sgB)),
      dihedral: computeBinderAngle(a, sgA, sgB, b),
    };
  }

  function getWorldKeyPoints(model, meta, cdrMode) {
    const c = model.centers[cdrMode] || model.centers.all;
    const origin = meta.origin_world_A;
    const basis = meta.basis_world_columns;
    return {
      cdrA: localToWorld(c[0], origin, basis),
      cdrB: localToWorld(c[1], origin, basis),
      sgA: localToWorld(meta.sg_local[0], origin, basis),
      sgB: localToWorld(meta.sg_local[1], origin, basis),
    };
  }

  function getProjAxes(proj) {
    if (proj === 'xz') return { ix: 0, iy: 2, lx: 'X (Å)', ly: 'Z (Å)' };
    if (proj === 'yz') return { ix: 1, iy: 2, lx: 'Y (Å)', ly: 'Z (Å)' };
    return { ix: 0, iy: 1, lx: 'X (Å)', ly: 'Y (Å)' };
  }

  function drawPill(ctx, x, y, text, bgColor, textColor = '#ffffff', borderColor = null) {
    ctx.save();
    ctx.font = '700 11px Inter, -apple-system, sans-serif';
    const tw = ctx.measureText(text).width;
    const ph = 20;
    const pw = tw + 14;
    const rx = x - pw / 2;
    const ry = y - ph / 2;
    const r = 10;

    ctx.beginPath();
    ctx.moveTo(rx + r, ry);
    ctx.arcTo(rx + pw, ry, rx + pw, ry + ph, r);
    ctx.arcTo(rx + pw, ry + ph, rx, ry + ph, r);
    ctx.arcTo(rx, ry + ph, rx, ry, r);
    ctx.arcTo(rx, ry, rx + pw, ry, r);
    ctx.closePath();

    ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.shadowColor = 'transparent';

    if (borderColor) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawSpot(ctx, p, color, label, labelOffset = [0, -16]) {
    if (!p) return;
    ctx.save();
    // Outer soft halo
    ctx.beginPath();
    ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
    ctx.fillStyle = color + '28';
    ctx.fill();

    // Crisp white ring + colored core
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    if (label) {
      drawPill(ctx, p.x + labelOffset[0], p.y + labelOffset[1], label, '#ffffff', color, color);
    }
    ctx.restore();
  }

  function drawDashedSegment(ctx, p1, p2, color, dashOffset = 0, width = 2.6) {
    if (!p1 || !p2) return;
    ctx.save();
    // White casing for visibility over protein ribbons
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = width + 2.4;
    ctx.setLineDash([7, 5]);
    ctx.lineDashOffset = -dashOffset;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Main colored dashed line
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Render live 3D spot-to-spot dashed overlay on top of the Mol* canvas!
   */
  function drawMolstarMetricOverlay(canvas, controller, worldPts, metricType, metrics, dashOffset = 0) {
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    if (!metricType || !controller || !worldPts) return;

    const pCdrA = controller.projectWorldToScreen(worldPts.cdrA, w, h);
    const pCdrB = controller.projectWorldToScreen(worldPts.cdrB, w, h);
    const pSgA = controller.projectWorldToScreen(worldPts.sgA, w, h);
    const pSgB = controller.projectWorldToScreen(worldPts.sgB, w, h);

    if (metricType === 'pair' && pCdrA && pCdrB) {
      drawDashedSegment(ctx, pCdrA, pCdrB, '#2563eb', dashOffset, 2.8);
      drawSpot(ctx, pCdrA, '#6838b8', 'CDR A', [0, -18]);
      drawSpot(ctx, pCdrB, '#e68a00', 'CDR B', [0, -18]);
      const mx = (pCdrA.x + pCdrB.x) / 2;
      const my = (pCdrA.y + pCdrB.y) / 2;
      drawPill(ctx, mx, my, `CDR A–B: ${metrics.pairDist.toFixed(1)} Å`, '#2563eb', '#ffffff');
    } else if (metricType === 'armA' && pSgA && pCdrA) {
      drawDashedSegment(ctx, pSgA, pCdrA, '#6838b8', dashOffset, 2.8);
      drawSpot(ctx, pSgA, '#64748b', 'SG_A (Cys145)', [0, 19]);
      drawSpot(ctx, pCdrA, '#6838b8', 'CDR A', [0, -18]);
      const mx = (pSgA.x + pCdrA.x) / 2;
      const my = (pSgA.y + pCdrA.y) / 2;
      drawPill(ctx, mx, my, `Arm A: ${metrics.armA.toFixed(1)} Å`, '#6838b8', '#ffffff');
    } else if (metricType === 'armB' && pSgB && pCdrB) {
      drawDashedSegment(ctx, pSgB, pCdrB, '#e68a00', dashOffset, 2.8);
      drawSpot(ctx, pSgB, '#64748b', 'SG_B (Cys145)', [0, 19]);
      drawSpot(ctx, pCdrB, '#e68a00', 'CDR B', [0, -18]);
      const mx = (pSgB.x + pCdrB.x) / 2;
      const my = (pSgB.y + pCdrB.y) / 2;
      drawPill(ctx, mx, my, `Arm B: ${metrics.armB.toFixed(1)} Å`, '#e68a00', '#ffffff');
    } else if (metricType === 'dihedral' && pCdrA && pSgA && pSgB && pCdrB) {
      const midWorld = [
        (worldPts.sgA[0] + worldPts.sgB[0]) / 2,
        (worldPts.sgA[1] + worldPts.sgB[1]) / 2,
        (worldPts.sgA[2] + worldPts.sgB[2]) / 2,
      ];
      const pMid = controller.projectWorldToScreen(midWorld, w, h) || {
        x: (pSgA.x + pSgB.x) / 2,
        y: (pSgA.y + pSgB.y) / 2,
      };

      // Draw clean V-angle sector between Arm A and Arm B at Hinge midpoint
      const angA = Math.atan2(pCdrA.y - pMid.y, pCdrA.x - pMid.x);
      const angB = Math.atan2(pCdrB.y - pMid.y, pCdrB.x - pMid.x);
      let diff = angB - angA;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      const arcR = 38;

      ctx.save();
      ctx.fillStyle = 'rgba(79, 70, 229, 0.14)';
      ctx.beginPath();
      ctx.moveTo(pMid.x, pMid.y);
      ctx.arc(pMid.x, pMid.y, arcR, angA, angA + diff, diff < 0);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#4f46e5';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(pMid.x, pMid.y, arcR, angA, angA + diff, diff < 0);
      ctx.stroke();
      ctx.restore();

      drawDashedSegment(ctx, pMid, pCdrA, '#6838b8', dashOffset, 2.6);
      drawDashedSegment(ctx, pMid, pCdrB, '#e68a00', dashOffset, 2.6);

      drawSpot(ctx, pCdrA, '#6838b8', 'CDR A', [0, -18]);
      drawSpot(ctx, pMid, '#4f46e5', 'Hinge (S–S)', [0, 20]);
      drawSpot(ctx, pCdrB, '#e68a00', 'CDR B', [0, -18]);

      const midAng = angA + diff / 2;
      const lx = pMid.x + Math.cos(midAng) * (arcR + 28);
      const ly = pMid.y + Math.sin(midAng) * (arcR + 28);
      const label = metrics.dihedral !== null ? `Binder Angle: ${metrics.dihedral.toFixed(1)}°` : 'Binder Angle N/A';
      drawPill(ctx, lx, ly, label, '#4f46e5', '#ffffff');
    }
  }

  /**
   * Draw 2D Spatial Projection + Gaussian KDE + Contours (Clean White Theme)
   */
  function drawSpatialPlot(canvas, models, sgLocal, opts) {
    const {
      cdrMode = 'all',
      proj = 'xy',
      showKde = true,
      showContour = true,
      sigma = 10,
      selectedId = null,
      fixedBounds = null,
      highlightMetric = null,
    } = opts;

    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { l: 38, r: 12, t: 12, b: 26 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const { ix, iy, lx, ly } = getProjAxes(proj);
    const ptsA = [];
    const ptsB = [];

    for (const m of models) {
      const c = m.centers[cdrMode] || m.centers.all;
      ptsA.push({ x: c[0][ix], y: c[0][iy], id: m.id, chain: 'A', model: m });
      ptsB.push({ x: c[1][ix], y: c[1][iy], id: m.id, chain: 'B', model: m });
    }

    let minX, maxX, minY, maxY;
    if (fixedBounds) {
      ({ minX, maxX, minY, maxY } = fixedBounds);
    } else {
      minX = -10; maxX = 10; minY = -10; maxY = 10;
      for (const p of ptsA) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      for (const p of ptsB) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const span = Math.max(maxX - minX, maxY - minY, 40) * 0.58;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      minX = cx - span; maxX = cx + span;
      minY = cy - span; maxY = cy + span;
    }

    const scale = Math.min(pw / (maxX - minX), ph / (maxY - minY));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const toSx = (x) => pad.l + pw / 2 + (x - cx) * scale;
    const toSy = (y) => pad.t + ph / 2 - (y - cy) * scale;

    // Subtle grid
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    const step = 40;
    for (let gx = Math.ceil(minX / step) * step; gx <= maxX; gx += step) {
      const sx = toSx(gx);
      if (sx >= pad.l && sx <= w - pad.r) {
        ctx.beginPath(); ctx.moveTo(sx, pad.t); ctx.lineTo(sx, h - pad.b); ctx.stroke();
      }
    }
    for (let gy = Math.ceil(minY / step) * step; gy <= maxY; gy += step) {
      const sy = toSy(gy);
      if (sy >= pad.t && sy <= h - pad.b) {
        ctx.beginPath(); ctx.moveTo(pad.l, sy); ctx.lineTo(w - pad.r, sy); ctx.stroke();
      }
    }

    // Origin crosshairs
    ctx.strokeStyle = '#cbd5e1';
    ctx.setLineDash([3, 3]);
    const ox = toSx(0), oy = toSy(0);
    ctx.beginPath(); ctx.moveTo(pad.l, oy); ctx.lineTo(w - pad.r, oy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ox, pad.t); ctx.lineTo(ox, h - pad.b); ctx.stroke();
    ctx.setLineDash([]);

    // 2D Gaussian KDE
    if (showKde && models.length > 0) {
      const cell = 6;
      const cols = Math.ceil(pw / cell);
      const rows = Math.ceil(ph / cell);
      const inv2s2 = 1 / (2 * sigma * sigma);
      const cut2 = (3 * sigma) * (3 * sigma);

      const buildWeighted = (pts) => {
        const map = new Map();
        for (const p of pts) {
          const k = `${Math.round(p.x * 10)},${Math.round(p.y * 10)}`;
          const prev = map.get(k);
          if (prev) prev.w += 1;
          else map.set(k, { x: p.x, y: p.y, w: 1 });
        }
        return Array.from(map.values());
      };

      const wA = buildWeighted(ptsA);
      const wB = buildWeighted(ptsB);
      const gA = new Float32Array(cols * rows);
      const gB = new Float32Array(cols * rows);
      let maxA = 0, maxB = 0;

      for (let r = 0; r < rows; r++) {
        const wy = cy - (pad.t + (r + 0.5) * cell - (pad.t + ph / 2)) / scale;
        for (let c = 0; c < cols; c++) {
          const wx = cx + (pad.l + (c + 0.5) * cell - (pad.l + pw / 2)) / scale;
          let sA = 0, sB = 0;
          for (let i = 0; i < wA.length; i++) {
            const dx = wx - wA[i].x, dy = wy - wA[i].y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= cut2) sA += wA[i].w * Math.exp(-d2 * inv2s2);
          }
          for (let i = 0; i < wB.length; i++) {
            const dx = wx - wB[i].x, dy = wy - wB[i].y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= cut2) sB += wB[i].w * Math.exp(-d2 * inv2s2);
          }
          const idx = r * cols + c;
          gA[idx] = sA;
          gB[idx] = sB;
          if (sA > maxA) maxA = sA;
          if (sB > maxB) maxB = sB;
        }
      }

      const maxCommon = Math.max(maxA, maxB, 1e-9);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const vA = gA[idx] / maxCommon;
          const vB = gB[idx] / maxCommon;
          if (vA > 0.04) {
            ctx.fillStyle = `rgba(104, 56, 184, ${(Math.min(vA, 1) * 0.28).toFixed(3)})`;
            ctx.fillRect(pad.l + c * cell, pad.t + r * cell, cell, cell);
          }
          if (vB > 0.04) {
            ctx.fillStyle = `rgba(240, 156, 20, ${(Math.min(vB, 1) * 0.30).toFixed(3)})`;
            ctx.fillRect(pad.l + c * cell, pad.t + r * cell, cell, cell);
          }
        }
      }

      if (showContour) {
        const levels = [0.25, 0.5, 0.75];
        const drawContourGrid = (grid, color) => {
          ctx.fillStyle = color;
          for (let r = 1; r < rows - 1; r++) {
            for (let c = 1; c < cols - 1; c++) {
              const v = grid[r * cols + c] / maxCommon;
              const vr = grid[r * cols + c + 1] / maxCommon;
              const vb = grid[(r + 1) * cols + c] / maxCommon;
              for (const lv of levels) {
                if ((v >= lv && (vr < lv || vb < lv)) || (v < lv && (vr >= lv || vb >= lv))) {
                  ctx.fillRect(pad.l + c * cell, pad.t + r * cell, 1.5, 1.5);
                  break;
                }
              }
            }
          }
        };
        drawContourGrid(gA, 'rgba(104, 56, 184, 0.55)');
        drawContourGrid(gB, 'rgba(230, 138, 0, 0.55)');
      }
    }

    // S-S Origin marker
    ctx.fillStyle = '#d97706';
    ctx.beginPath();
    ctx.arc(ox, oy, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const hitTargets = [];
    let selectedPair = null;

    for (let i = 0; i < models.length; i++) {
      const pA = ptsA[i];
      const pB = ptsB[i];
      const sxA = toSx(pA.x), syA = toSy(pA.y);
      const sxB = toSx(pB.x), syB = toSy(pB.y);
      if (pA.id === selectedId) selectedPair = { sxA, syA, sxB, syB, model: pA.model };

      ctx.fillStyle = 'rgba(104, 56, 184, 0.72)';
      ctx.beginPath(); ctx.arc(sxA, syA, 2.2, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = 'rgba(230, 138, 0, 0.78)';
      ctx.beginPath(); ctx.arc(sxB, syB, 2.2, 0, Math.PI * 2); ctx.fill();

      hitTargets.push({ sx: sxA, sy: syA, id: pA.id, chain: 'A', x: pA.x, y: pA.y });
      hitTargets.push({ sx: sxB, sy: syB, id: pB.id, chain: 'B', x: pB.x, y: pB.y });
    }

    // Selected pair highlight + synced metric highlight
    if (selectedPair) {
      const { sxA, syA, sxB, syB } = selectedPair;
      const sgA = { x: toSx(sgLocal[0][ix]), y: toSy(sgLocal[0][iy]) };
      const sgB = { x: toSx(sgLocal[1][ix]), y: toSy(sgLocal[1][iy]) };

      ctx.save();
      ctx.setLineDash([4, 3]);
      if (highlightMetric === 'armA') {
        ctx.strokeStyle = '#6838b8'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(sgA.x, sgA.y); ctx.lineTo(sxA, syA); ctx.stroke();
      } else if (highlightMetric === 'armB') {
        ctx.strokeStyle = '#e68a00'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(sgB.x, sgB.y); ctx.lineTo(sxB, syB); ctx.stroke();
      } else if (highlightMetric === 'dihedral') {
        ctx.strokeStyle = '#4f46e5'; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.moveTo(sxA, syA); ctx.lineTo(sgA.x, sgA.y); ctx.lineTo(sgB.x, sgB.y); ctx.lineTo(sxB, syB); ctx.stroke();
      } else {
        ctx.strokeStyle = '#2563eb'; ctx.lineWidth = highlightMetric === 'pair' ? 2.6 : 1.7;
        ctx.beginPath(); ctx.moveTo(sxA, syA); ctx.lineTo(sxB, syB); ctx.stroke();
      }
      ctx.restore();

      for (const [sx, sy, col] of [[sxA, syA, '#6838b8'], [sxB, syB, '#e68a00']]) {
        ctx.fillStyle = col;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Axis labels
    ctx.fillStyle = '#64748b';
    ctx.font = '600 10px "IBM Plex Sans KR", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(lx, pad.l + pw / 2, h - 6);
    ctx.save();
    ctx.translate(12, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(ly, 0, 0);
    ctx.restore();

    ctx.textAlign = 'right';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`[${Math.round(minX)}, ${Math.round(maxX)}] Å`, w - 8, 16);

    return hitTargets;
  }

  /**
   * Smooth 1D Gaussian KDE Density Curve + Soft Gradient Fill + Baseline Rug Ticks
   * Replaces clunky bar histograms with a sleek scientific density plot.
   */
  function drawSmoothDensity(canvas, seriesList, opts) {
    const {
      min,
      max,
      bandwidth = null,
      selectedVals = [],
      unit = 'Å',
      modelsWithVals = null,
    } = opts;
    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { l: 14, r: 14, t: 16, b: 24 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal guide lines
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    for (let g = 1; g <= 2; g++) {
      const y = pad.t + ph - (ph * g) / 3;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    }

    const steps = 96;
    const bw = bandwidth || (max - min) * 0.045;
    const inv2bw2 = 1 / (2 * bw * bw);

    const curves = seriesList.map((s) => {
      const clean = s.values.filter((v) => v !== null && !Number.isNaN(v));
      const ys = new Float32Array(steps);
      if (clean.length > 0) {
        for (let i = 0; i < steps; i++) {
          const x = min + ((max - min) * i) / (steps - 1);
          let sum = 0;
          for (let j = 0; j < clean.length; j++) {
            const d = x - clean[j];
            sum += Math.exp(-d * d * inv2bw2);
          }
          ys[i] = sum / clean.length;
        }
      }
      return { ...s, ys, clean };
    });

    const maxY = Math.max(1e-6, ...curves.flatMap((c) => Array.from(c.ys))) * 1.15;
    const toX = (v) => pad.l + ((v - min) / (max - min)) * pw;
    const toY = (d) => pad.t + ph - (d / maxY) * ph;

    // Draw each smooth curve with vertical gradient fill
    for (const c of curves) {
      const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
      grad.addColorStop(0, c.fillTop);
      grad.addColorStop(1, c.fillBottom);

      ctx.beginPath();
      ctx.moveTo(pad.l, pad.t + ph);
      for (let i = 0; i < steps; i++) {
        const x = pad.l + (pw * i) / (steps - 1);
        ctx.lineTo(x, toY(c.ys[i]));
      }
      ctx.lineTo(w - pad.r, pad.t + ph);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Smooth stroke
      ctx.beginPath();
      for (let i = 0; i < steps; i++) {
        const x = pad.l + (pw * i) / (steps - 1);
        const y = toY(c.ys[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = c.stroke;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Subtle baseline rug ticks (sampled up to 80 ticks)
      ctx.strokeStyle = c.stroke + '44';
      ctx.lineWidth = 1;
      const stride = Math.max(1, Math.floor(c.clean.length / 80));
      for (let j = 0; j < c.clean.length; j += stride) {
        const rx = toX(c.clean[j]);
        ctx.beginPath();
        ctx.moveTo(rx, pad.t + ph);
        ctx.lineTo(rx, pad.t + ph - 4);
        ctx.stroke();
      }
    }

    // Selected model indicator(s): crisp dashed vertical line + glowing dot on curve
    selectedVals.forEach((sv, idx) => {
      if (sv === null || sv === undefined || Number.isNaN(sv)) return;
      const sx = toX(sv);
      if (sx < pad.l || sx > w - pad.r) return;
      const col = curves[idx]?.stroke || '#0f172a';
      const ci = Math.max(0, Math.min(steps - 1, Math.round(((sv - min) / (max - min)) * (steps - 1))));
      const sy = toY(curves[idx]?.ys[ci] || 0);

      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, pad.t + 2);
      ctx.lineTo(sx, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = col;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    // Clean baseline axis + ticks
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t + ph);
    ctx.lineTo(w - pad.r, pad.t + ph);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = '500 10px "IBM Plex Sans KR", sans-serif';
    ctx.textAlign = 'center';
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const v = min + ((max - min) * t) / ticks;
      const x = pad.l + (pw * t) / ticks;
      ctx.fillText(`${Math.round(v)}${t === ticks ? unit : ''}`, x, h - 6);
    }

    // Return hit mapping for click-to-select nearest model by value
    return {
      padL: pad.l,
      pw,
      min,
      max,
      modelsWithVals: modelsWithVals || [],
    };
  }

  /**
   * Draw overlaid normalized smooth density curves for N linkers (same axes!)
   */
  function drawCompareOverlay(canvas, seriesEntries, opts) {
    const { min, max, unit = 'Å', bandwidth = null } = opts;
    const styled = seriesEntries.map((s) => ({
      values: s.values,
      stroke: s.color,
      fillTop: s.color + '30',
      fillBottom: s.color + '05',
    }));
    drawSmoothDensity(canvas, styled, { min, max, unit, bandwidth });
  }

  /**
   * Draw residue-by-residue backbone RMSF line chart (White Theme)
   */
  function drawRmsfChart(canvas, rmsfLinkers) {
    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { l: 46, r: 20, t: 18, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const maxRmsf = Math.max(
      8,
      ...rmsfLinkers.flatMap((l) => l.per_residue.map((r) => r.bb_mean_rmsf))
    ) * 1.1;

    ctx.strokeStyle = '#f1f5f9';
    ctx.fillStyle = '#64748b';
    ctx.font = '500 10.5px Inter, sans-serif';
    ctx.textAlign = 'right';
    for (let v = 0; v <= maxRmsf; v += 2) {
      const y = pad.t + ph - (v / maxRmsf) * ph;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText(`${v.toFixed(0)} Å`, pad.l - 6, y + 3);
    }

    const n = Math.max(...rmsfLinkers.map((l) => l.per_residue.length));
    const toX = (i) => pad.l + (pw * i) / Math.max(1, n - 1);
    const toY = (val) => pad.t + ph - (val / maxRmsf) * ph;

    const palette = ['#2563eb', '#ea580c'];
    const points = [];
    rmsfLinkers.forEach((linker, li) => {
      const col = palette[li % palette.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      linker.per_residue.forEach((r, i) => {
        const x = toX(i);
        const y = toY(r.bb_mean_rmsf);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      linker.per_residue.forEach((r, i) => {
        const x = toX(i);
        const y = toY(r.bb_mean_rmsf);
        ctx.fillStyle = col;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        points.push({ x, y, linker: linker.name, resid: r.resid, aa: r.aa, val: r.bb_mean_rmsf });
      });
    });

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.l, pad.t + ph); ctx.lineTo(w - pad.r, pad.t + ph); ctx.stroke();

    ctx.textAlign = 'center';
    for (let i = 0; i < n; i++) {
      const x = toX(i);
      const aa0 = rmsfLinkers[0]?.per_residue[i]?.aa || '';
      const aa1 = rmsfLinkers[1]?.per_residue[i]?.aa || '';
      ctx.fillStyle = '#64748b';
      ctx.fillText(`${i + 1}`, x, pad.t + ph + 14);
      ctx.fillStyle = '#2563eb';
      ctx.fillText(aa0, x - 5, pad.t + ph + 28);
      ctx.fillStyle = '#ea580c';
      ctx.fillText(aa1, x + 5, pad.t + ph + 28);
    }

    return points;
  }

  global.DashboardPlots = {
    computeModelMetrics,
    getWorldKeyPoints,
    drawMolstarMetricOverlay,
    drawSpatialPlot,
    drawSmoothDensity,
    drawCompareOverlay,
    drawRmsfChart,
  };
})(window);

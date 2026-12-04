/**
 * Main Application Controller for Mol* Linker-Domain Ensemble Dashboard
 */
(function () {
  'use strict';

  const state = {
    manifest: null,
    spatialCache: new Map(),
    partCache: new Map(),
    blobCache: new Map(),
    presetCache: new Map(),
    customDomains: { A: null, B: null },
    swapConfig: {
      A: { id: 'vhh', name: '1MEL VHH', chain: 'A', resid: 132 },
      B: { id: 'fab', name: '1N8Z Fab', chain: 'H', resid: 220 },
    },
    swappedContext: null,
    dataset: null,
    spatial: null,
    filteredModels: [],
    selectedModel: null,
    filterA: 'all',
    filterB: 'all',
    cdrMode: 'all',
    colorPreset: 'domain',
    proj: 'xy',
    showKde: true,
    showContour: true,
    sigma: 8,
    isPlaying: false,
    playTimer: null,
    playIdx: 0,
    isOverlay: false,
    activeTab: 'explorer',
    compareSelectedIds: null,
    rmsfInitialized: false,
    hoveredMetric: null,
    pinnedMetric: null,
    overlayRafId: null,
    dashOffset: 0,
    spatialHits: [],
    densityPairMeta: null,
    densityDihMeta: null,
    rmsfHits: [],
  };

  let mainMolstar = null;
  let rmsfMolstars = [null, null];

  const $ = (id) => document.getElementById(id);

  function resolvePdbUrl(dataset, model) {
    const base = new URL(dataset.pdb_base_url, window.location.href);
    return new URL(model.file, base).href;
  }

  async function fetchTextCached(url) {
    if (!state.partCache.has(url)) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      state.partCache.set(url, await res.text());
    }
    return state.partCache.get(url);
  }

  /**
   * Returns a loadable PDB URL (either direct file URL locally, or an on-the-fly
   * assembled Blob URL from shared Fc + Arm A + Arm B parts on GitHub Pages).
   */
  async function getModelPdbUrl(dataset, model) {
    if (state.swappedContext) {
      const ctx = state.swappedContext;
      const cacheKey = `swap:${ctx.sig}:${model.id}`;
      if (state.blobCache.has(cacheKey)) return state.blobCache.get(cacheKey);
      const armA = ctx.armAMap.get(model.clusterA);
      const armB = ctx.armBMap.get(model.clusterB);
      const pdbText = window.DomainSwapper.buildCombinedPDB(armA, armB, ctx.fcAText, ctx.fcBText);
      const blobUrl = URL.createObjectURL(new Blob([pdbText], { type: 'text/plain' }));
      state.blobCache.set(cacheKey, blobUrl);
      return blobUrl;
    }
    if (!dataset.modular_parts) {
      return resolvePdbUrl(dataset, model);
    }
    const cacheKey = `${dataset.id}:${model.id}`;
    if (state.blobCache.has(cacheKey)) {
      return state.blobCache.get(cacheKey);
    }
    const p = dataset.modular_parts;
    const fA = String(model.clusterA).padStart(3, '0');
    const fB = String(model.clusterB).padStart(3, '0');
    const [armA, fcA, armB, fcB] = await Promise.all([
      fetchTextCached(`${p.arm_a_dir}/frame_${fA}.pdb`),
      fetchTextCached(p.fc_a),
      fetchTextCached(`${p.arm_b_dir}/frame_${fB}.pdb`),
      fetchTextCached(p.fc_b),
    ]);
    const pdbText = `${armA.trimEnd()}\n${fcA.trimEnd()}\nTER\n${armB.trimEnd()}\n${fcB.trimEnd()}\nTER\nEND\n`;
    const blobUrl = URL.createObjectURL(new Blob([pdbText], { type: 'text/plain' }));
    state.blobCache.set(cacheKey, blobUrl);
    return blobUrl;
  }

  // ---- Domain Swapper (VHH / scFv / Fab / User PDB) ----

  async function getParsedDomain(side) {
    const cfg = state.swapConfig[side];
    if (cfg.id === 'custom' && state.customDomains[side]) {
      return state.customDomains[side];
    }
    const preset = (state.manifest.domain_presets || []).find((p) => p.id === cfg.id);
    if (!preset) throw new Error(`Preset ${cfg.id} not found`);
    if (!state.presetCache.has(preset.id)) {
      const txt = await fetchTextCached(preset.pdb_url);
      state.presetCache.set(preset.id, window.DomainSwapper.parsePDB(txt));
    }
    return state.presetCache.get(preset.id);
  }

  function populateAnchorSelect(side, parsed, preferredChain, preferredResid) {
    const sel = $(`swap-anchor-${side.toLowerCase()}`);
    const lbl = $(`swap-anchor-${side.toLowerCase()}-label`);
    const totalRes = parsed.chains.reduce((s, c) => s + c.count, 0);
    lbl.textContent = `${parsed.chains.length}체인 · ${totalRes}aa`;

    const opts = [];
    for (const c of parsed.chains) {
      // Offer C-terminal residue first, plus last few residues for fine-tuning
      const tail = c.residues.slice(-4).reverse();
      for (const r of tail) {
        opts.push({ val: `${c.chain}:${r}`, label: `${c.chain}:${r}` });
      }
    }
    sel.innerHTML = opts.map((o) => `<option value="${o.val}">${o.label}</option>`).join('');

    const target = `${preferredChain}:${preferredResid}`;
    if (opts.some((o) => o.val === target)) {
      sel.value = target;
    } else if (opts.length) {
      sel.value = opts[0].val;
    }
    const [ch, rs] = sel.value.split(':');
    state.swapConfig[side].chain = ch;
    state.swapConfig[side].resid = Number(rs);
  }

  async function initSwapperControls() {
    const presets = state.manifest.domain_presets || [];
    for (const side of ['A', 'B']) {
      const s = side.toLowerCase();
      const sel = $(`swap-sel-${s}`);
      sel.innerHTML = presets.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
      sel.value = state.swapConfig[side].id;

      const parsed = await getParsedDomain(side);
      const preset = presets.find((p) => p.id === state.swapConfig[side].id);
      populateAnchorSelect(side, parsed, preset?.default_chain, preset?.default_resid);

      sel.addEventListener('change', async (e) => {
        const val = e.target.value;
        state.swapConfig[side].id = val;
        const p = presets.find((x) => x.id === val);
        state.swapConfig[side].name = p ? p.id.toUpperCase() : (state.customDomains[side]?.fileName || 'Custom');
        const dom = await getParsedDomain(side);
        populateAnchorSelect(side, dom, p?.default_chain || dom.chains[0]?.chain, p?.default_resid || dom.chains[0]?.last);
      });

      $(`swap-anchor-${s}`).addEventListener('change', (e) => {
        const [ch, rs] = e.target.value.split(':');
        state.swapConfig[side].chain = ch;
        state.swapConfig[side].resid = Number(rs);
      });

      $(`btn-upload-${s}`).addEventListener('click', () => $(`swap-file-${s}`).click());
      $(`swap-file-${s}`).addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        const dom = window.DomainSwapper.parsePDB(text);
        if (!dom.atoms.length) {
          alert('유효한 ATOM 레코드가 없는 PDB 파일입니다.');
          return;
        }
        dom.fileName = file.name.replace(/\.pdb$/i, '');
        state.customDomains[side] = dom;
        state.swapConfig[side].id = 'custom';
        state.swapConfig[side].name = dom.fileName.slice(0, 14);

        let customOpt = sel.querySelector('option[value="custom"]');
        if (!customOpt) {
          customOpt = document.createElement('option');
          customOpt.value = 'custom';
          sel.appendChild(customOpt);
        }
        customOpt.textContent = `업로드: ${file.name}`;
        sel.value = 'custom';
        populateAnchorSelect(side, dom, dom.chains[0].chain, dom.chains[0].last);
        await applyDomainSwap();
      });
    }

    $('btn-apply-swap').addEventListener('click', () => applyDomainSwap());
  }

  async function applyDomainSwap() {
    if (!state.dataset) return;
    stopPlayback();
    state.isOverlay = false;
    $('btn-overlay-reps').classList.remove('active-toggle');

    const cfgA = state.swapConfig.A;
    const cfgB = state.swapConfig.B;
    const labelA = cfgA.id === 'scfv' ? '1QOK scFv' : cfgA.id === 'vhh' ? '1MEL VHH' : cfgA.id === 'fab' ? '1N8Z Fab' : cfgA.name;
    const labelB = cfgB.id === 'scfv' ? '1QOK scFv' : cfgB.id === 'vhh' ? '1MEL VHH' : cfgB.id === 'fab' ? '1N8Z Fab' : cfgB.name;
    const shortA = cfgA.id === 'scfv' ? '1QOK' : cfgA.id === 'vhh' ? '1MEL' : cfgA.id === 'fab' ? '1N8Z' : cfgA.name.slice(0, 8);
    const shortB = cfgB.id === 'scfv' ? '1QOK' : cfgB.id === 'vhh' ? '1MEL' : cfgB.id === 'fab' ? '1N8Z' : cfgB.name.slice(0, 8);
    $('swap-status-badge').textContent = `${shortA} + ${shortB}`;
    $('legend-a-name').textContent = `${labelA} (A)`;
    $('legend-b-name').textContent = `${labelB} (B)`;

    const lp = state.dataset.linker_parts;
    if (!lp) return;

    showLoading(`${labelA}(A) + ${labelB}(B) 강체 접합 및 충돌 선별 중...`);
    try {
      const [domA, domB, baseSpatial, fcAText, fcBText] = await Promise.all([
        getParsedDomain('A'),
        getParsedDomain('B'),
        getSpatialData(state.dataset),
        fetchTextCached(lp.fc_a),
        fetchTextCached(lp.fc_b),
      ]);

      const fcAtoms = [
        ...window.DomainSwapper.parsePDB(fcAText).atoms,
        ...window.DomainSwapper.parsePDB(fcBText).atoms,
      ];
      const fcGrid = new window.DomainSwapper.VoxelGrid(fcAtoms, 3.6);

      // Load pure linker frames
      const [linkersA, linkersB] = await Promise.all([
        Promise.all(lp.frames_a.map(async (f) => ({
          frame: f,
          atoms: window.DomainSwapper.parsePDB(await fetchTextCached(`${lp.linker_a_dir}/frame_${String(f).padStart(3, '0')}.pdb`)).atoms,
        }))),
        Promise.all(lp.frames_b.map(async (f) => ({
          frame: f,
          atoms: window.DomainSwapper.parsePDB(await fetchTextCached(`${lp.linker_b_dir}/frame_${String(f).padStart(3, '0')}.pdb`)).atoms,
        }))),
      ]);

      const armAMap = new Map();
      const armBMap = new Map();
      const validA = [];
      const validB = [];

      const presetA = (state.manifest.domain_presets || []).find((p) => p.id === cfgA.id);
      const presetB = (state.manifest.domain_presets || []).find((p) => p.id === cfgB.id);
      const cdrA = cfgA.id === 'custom' ? null : (presetA?.cdr_residues || null);
      const cdrB = cfgB.id === 'custom' ? null : (presetB?.cdr_residues || null);

      // Graft & screen each Arm A against Fc
      for (const item of linkersA) {
        const grafted = window.DomainSwapper.graftDomainOntoLinker(domA, cfgA.chain, cfgA.resid, item.atoms, 'A', cdrA);
        armAMap.set(item.frame, grafted);
        const domOnly = [...grafted.primaryAtoms, ...grafted.partnerGroups.flatMap((g) => g.atoms)];
        if (!fcGrid.hasClash(domOnly, 0.65, 2)) validA.push(item.frame);
      }

      // Graft & screen each Arm B against Fc
      for (const item of linkersB) {
        const grafted = window.DomainSwapper.graftDomainOntoLinker(domB, cfgB.chain, cfgB.resid, item.atoms, 'B', cdrB);
        armBMap.set(item.frame, grafted);
        const domOnly = [...grafted.primaryAtoms, ...grafted.partnerGroups.flatMap((g) => g.atoms)];
        if (!fcGrid.hasClash(domOnly, 0.65, 2)) validB.push(item.frame);
      }

      // Fallback if bulky domain clashes with Fc in all frames: keep top least-clashing frames
      const useA = validA.length ? validA : lp.frames_a.slice(0, 8);
      const useB = validB.length ? validB : lp.frames_b.slice(0, 8);

      // Build voxel grids for valid A arms & screen A x B pairs
      const aGrids = new Map();
      for (const fa of useA) {
        aGrids.set(fa, new window.DomainSwapper.VoxelGrid(armAMap.get(fa).allMobile, 3.6));
      }

      const origin = baseSpatial.meta.origin_world_A;
      const basis = baseSpatial.meta.basis_world_columns;
      const models = [];

      for (const fa of useA) {
        const gA = aGrids.get(fa);
        const aData = armAMap.get(fa);
        const locA = window.DomainSwapper.worldToLocal(aData.centerWorld, origin, basis);
        for (const fb of useB) {
          const bData = armBMap.get(fb);
          if (gA.hasClash(bData.allMobile, 0.65, 2)) continue;
          const locB = window.DomainSwapper.worldToLocal(bData.centerWorld, origin, basis);
          const id = `A_frame_${String(fa).padStart(3, '0')}_B_frame_${String(fb).padStart(3, '0')}`;
          models.push({
            id,
            clusterA: fa,
            clusterB: fb,
            file: '',
            centers: { all: [locA, locB] },
          });
        }
      }

      // Fallback if all cross pairs clashed
      if (!models.length) {
        for (const fa of useA.slice(0, 4)) {
          const locA = window.DomainSwapper.worldToLocal(armAMap.get(fa).centerWorld, origin, basis);
          for (const fb of useB.slice(0, 4)) {
            const locB = window.DomainSwapper.worldToLocal(armBMap.get(fb).centerWorld, origin, basis);
            models.push({
              id: `A_frame_${String(fa).padStart(3, '0')}_B_frame_${String(fb).padStart(3, '0')}`,
              clusterA: fa,
              clusterB: fb,
              file: '',
              centers: { all: [locA, locB] },
            });
          }
        }
      }

      // Pick up to 20 spatially diverse representatives (farthest-point sampling on [locA, locB])
      const reps = [];
      const nRep = Math.min(20, models.length);
      const chosenIdx = [0];
      const minD = new Float64Array(models.length).fill(Infinity);
      const feat = (m) => [...m.centers.all[0], ...m.centers.all[1]];
      for (let k = 1; k < nRep; k++) {
        const prevF = feat(models[chosenIdx[chosenIdx.length - 1]]);
        let bestI = 0, bestDist = -1;
        for (let i = 0; i < models.length; i++) {
          const f = feat(models[i]);
          let d2 = 0;
          for (let j = 0; j < 6; j++) d2 += (f[j] - prevF[j]) ** 2;
          if (d2 < minD[i]) minD[i] = d2;
          if (minD[i] > bestDist) { bestDist = minD[i]; bestI = i; }
        }
        chosenIdx.push(bestI);
      }
      chosenIdx.forEach((mi, idx) => {
        const m = models[mi];
        reps.push({
          cluster: idx,
          member_count: Math.max(1, Math.round(models.length / nRep)),
          frame_A: m.clusterA,
          frame_B: m.clusterB,
          model_id: m.id,
          pdb_url: '',
        });
      });

      const sampleA = armAMap.get(models[0].clusterA);
      const sampleB = armBMap.get(models[0].clusterB);
      const swappedDomains = {
        ...state.dataset.domains,
        is_swapped: true,
        domain_A: { ...state.dataset.domains.domain_A, start: sampleA.domainStart, end: sampleA.domainEnd },
        linker_A: { ...state.dataset.domains.linker_A, start: sampleA.linkerStart, end: sampleA.linkerEnd },
        fc_A: { start: sampleA.fcStart, end: sampleA.fcEnd },
        cdr_A: { residues: sampleA.cdrPrimary || [] },
        cdr_A_partners: sampleA.cdrPartners || [],
        domain_B: { ...state.dataset.domains.domain_B, start: sampleB.domainStart, end: sampleB.domainEnd },
        linker_B: { ...state.dataset.domains.linker_B, start: sampleB.linkerStart, end: sampleB.linkerEnd },
        fc_B: { start: sampleB.fcStart, end: sampleB.fcEnd },
        cdr_B: { residues: sampleB.cdrPrimary || [] },
        cdr_B_partners: sampleB.cdrPartners || [],
      };

      const sig = `${state.dataset.id}:${cfgA.id}:${cfgA.chain}:${cfgA.resid}:${cfgB.id}:${cfgB.chain}:${cfgB.resid}`;
      state.swappedContext = {
        sig,
        armAMap,
        armBMap,
        fcAText,
        fcBText,
        representatives: reps,
        domains: swappedDomains,
        validCount: models.length,
      };
      state.spatial = { meta: baseSpatial.meta, models };
      state.filterA = 'all';
      state.filterB = 'all';
      populateFilters();
      renderRepList();
      applyFilters();
      await selectModel(models[chosenIdx[0]], false);
    } catch (err) {
      console.error('Domain swap error:', err);
      alert(`도메인 접합 오류: ${err.message}`);
    } finally {
      hideLoading();
    }
  }

  function showLoading(text) {
    const el = $('molstar-loading');
    $('molstar-loading-text').textContent = text;
    el.classList.add('visible');
  }

  function hideLoading() {
    $('molstar-loading').classList.remove('visible');
  }

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
  }

  async function getSpatialData(dataset) {
    if (!state.spatialCache.has(dataset.id)) {
      const data = await fetchJson(dataset.spatial_data_url);
      state.spatialCache.set(dataset.id, data);
    }
    return state.spatialCache.get(dataset.id);
  }

  function meanStd(vals) {
    const clean = vals.filter((v) => v !== null && !Number.isNaN(v));
    if (!clean.length) return { mean: 0, std: 0, min: 0, max: 0 };
    const mean = clean.reduce((a, b) => a + b, 0) / clean.length;
    const std = Math.sqrt(clean.reduce((a, b) => a + (b - mean) ** 2, 0) / clean.length);
    return { mean, std, min: Math.min(...clean), max: Math.max(...clean) };
  }

  // ---- Live 3D Dashed Measurement Overlay Loop ----

  function getActiveMetric() {
    return state.hoveredMetric || state.pinnedMetric;
  }

  function render3DOverlayFrame() {
    const metric = getActiveMetric();
    const overlayCanvas = $('molstar-overlay-canvas');
    if (!metric || !mainMolstar || !state.selectedModel || !state.spatial || state.isOverlay || state.activeTab !== 'explorer') {
      if (overlayCanvas) {
        const ctx = overlayCanvas.getContext('2d');
        ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
      state.overlayRafId = null;
      return;
    }

    state.dashOffset = (state.dashOffset + 0.45) % 24;
    const worldPts = window.DashboardPlots.getWorldKeyPoints(
      state.selectedModel,
      state.spatial.meta,
      state.cdrMode
    );
    const metrics = window.DashboardPlots.computeModelMetrics(
      state.selectedModel,
      state.spatial.meta.sg_local,
      state.cdrMode
    );

    window.DashboardPlots.drawMolstarMetricOverlay(
      overlayCanvas,
      mainMolstar,
      worldPts,
      metric,
      metrics,
      state.dashOffset
    );
    state.overlayRafId = requestAnimationFrame(render3DOverlayFrame);
  }

  function syncOverlayLoop() {
    if (getActiveMetric() && !state.overlayRafId) {
      state.overlayRafId = requestAnimationFrame(render3DOverlayFrame);
    } else if (!getActiveMetric() && state.overlayRafId) {
      cancelAnimationFrame(state.overlayRafId);
      state.overlayRafId = null;
      const overlayCanvas = $('molstar-overlay-canvas');
      if (overlayCanvas) {
        overlayCanvas.getContext('2d').clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
    }
    renderExplorerPlots();
  }

  // ---- Dataset & Filtering ----

  async function selectDataset(datasetId) {
    stopPlayback();
    state.isOverlay = false;
    $('btn-overlay-reps').classList.remove('active-toggle');

    const ds = state.manifest.datasets.find((d) => d.id === datasetId) || state.manifest.datasets[0];
    state.dataset = ds;
    state.filterA = 'all';
    state.filterB = 'all';

    $('dataset-select').value = ds.id;
    $('ds-count-badge').textContent = `${ds.valid_count.toLocaleString()} 통과`;
    $('seq-a').textContent = ds.linker_A;
    $('seq-b').textContent = ds.linker_B;

    showLoading('공간 데이터 불러오는 중...');
    state.spatial = await getSpatialData(ds);
    hideLoading();

    await applyDomainSwap();
  }

  function populateFilters() {
    const models = state.spatial.models;
    const validA = new Set();
    const validB = new Set();
    for (const m of models) {
      if (state.filterB === 'all' || String(m.clusterB) === state.filterB) validA.add(m.clusterA);
      if (state.filterA === 'all' || String(m.clusterA) === state.filterA) validB.add(m.clusterB);
    }

    const fillSelect = (selId, current, validSet) => {
      const sel = $(selId);
      const sorted = Array.from(validSet).sort((a, b) => a - b);
      sel.innerHTML = `<option value="all">전체 (${sorted.length})</option>` +
        sorted.map((v) => `<option value="${v}">Frame ${String(v).padStart(3, '0')}</option>`).join('');
      sel.value = validSet.has(Number(current)) ? current : 'all';
    };

    fillSelect('filter-a', state.filterA, validA);
    fillSelect('filter-b', state.filterB, validB);
  }

  function applyFilters() {
    state.filteredModels = state.spatial.models.filter((m) => {
      if (state.filterA !== 'all' && String(m.clusterA) !== state.filterA) return false;
      if (state.filterB !== 'all' && String(m.clusterB) !== state.filterB) return false;
      return true;
    });
    const total = state.spatial.models.length;
    const filtered = state.filteredModels.length;
    $('ds-count-badge').textContent = filtered === total
      ? `${total.toLocaleString()} 통과`
      : `${filtered.toLocaleString()} / ${total.toLocaleString()}`;
    if (state.selectedModel && !state.filteredModels.some((m) => m.id === state.selectedModel.id)) {
      if (state.filteredModels.length > 0) {
        selectModel(state.filteredModels[0], true);
        return;
      }
    }
    renderExplorerPlots();
  }

  function getActiveReps() {
    return state.swappedContext ? state.swappedContext.representatives : state.dataset.representatives;
  }

  function getActiveDomains() {
    return state.swappedContext ? state.swappedContext.domains : state.dataset.domains;
  }

  function renderRepList() {
    const list = $('rep-list');
    const reps = getActiveReps();
    const total = state.swappedContext ? state.swappedContext.validCount : state.dataset.valid_count;
    list.innerHTML = reps.map((r, idx) => {
      const active = state.selectedModel && state.selectedModel.id === r.model_id ? 'active' : '';
      return `
        <div class="rep-item ${active}" data-rep-idx="${idx}" style="padding:5px 8px;">
          <span class="rep-main" style="font-family:'IBM Plex Mono',monospace; font-size:11px;">#${String(r.cluster).padStart(2, '0')} · A${String(r.frame_A).padStart(3, '0')} / B${String(r.frame_B).padStart(3, '0')}</span>
        </div>
      `;
    }).join('');

    list.querySelectorAll('.rep-item').forEach((el) => {
      el.addEventListener('click', () => {
        stopPlayback();
        const idx = Number(el.dataset.repIdx);
        const rep = getActiveReps()[idx];
        const m = state.spatial.models.find((x) => x.id === rep.model_id);
        if (m) {
          state.playIdx = idx;
          selectModel(m, true);
        }
      });
    });
  }

  // ---- Model Selection & Mol* Sync ----

  async function selectModel(model, keepCamera = true) {
    if (!model) return;
    state.selectedModel = model;
    state.isOverlay = false;
    $('btn-overlay-reps').classList.remove('active-toggle');

    const reps = getActiveReps();
    const repIdx = reps.findIndex((r) => r.model_id === model.id);
    $('selected-model-title').textContent = model.id;
    $('selected-model-tag').textContent = repIdx >= 0
      ? `대표 #${String(repIdx).padStart(2, '0')}`
      : `A${model.clusterA} / B${model.clusterB}`;

    const pdbUrl = await getModelPdbUrl(state.dataset, model);
    $('btn-download-pdb').href = pdbUrl;
    $('btn-download-pdb').setAttribute('download', `${model.id}.pdb`);

    const m = window.DashboardPlots.computeModelMetrics(model, state.spatial.meta.sg_local, state.cdrMode);
    $('m-cdr-dist').textContent = `${m.pairDist.toFixed(1)} Å`;
    $('m-arm-a').textContent = `${m.armA.toFixed(1)} Å`;
    $('m-arm-b').textContent = `${m.armB.toFixed(1)} Å`;
    $('m-dihedral').textContent = m.dihedral !== null ? `${m.dihedral.toFixed(1)}°` : 'N/A';

    document.querySelectorAll('.rep-item').forEach((el) => {
      const idx = Number(el.dataset.repIdx);
      el.classList.toggle('active', idx === repIdx);
    });

    renderExplorerPlots();

    if (mainMolstar) {
      showLoading(`Mol* 로드 중: ${model.id}.pdb`);
      try {
        await mainMolstar.loadSinglePDB(pdbUrl, getActiveDomains(), state.colorPreset, keepCamera);
      } catch (err) {
        console.error('Mol* load error:', err);
      } finally {
        hideLoading();
      }
    }
    syncOverlayLoop();
  }

  // ---- Playback & 20-Rep Overlay ----

  function stopPlayback() {
    state.isPlaying = false;
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = null;
    }
    $('btn-play-reps').textContent = '▶ 재생';
    $('btn-play-reps').classList.remove('active-toggle');
  }

  function togglePlayback() {
    if (state.isPlaying) {
      stopPlayback();
      return;
    }
    state.isPlaying = true;
    $('btn-play-reps').textContent = '⏸ 정지';
    $('btn-play-reps').classList.add('active-toggle');

    const step = async () => {
      if (!state.isPlaying) return;
      const reps = getActiveReps();
      state.playIdx = (state.playIdx + 1) % reps.length;
      const m = state.spatial.models.find((x) => x.id === reps[state.playIdx].model_id);
      if (m) await selectModel(m, true);
    };
    step();
    state.playTimer = setInterval(step, 1600);
  }

  async function toggleOverlay() {
    stopPlayback();
    if (state.isOverlay) {
      if (state.selectedModel) await selectModel(state.selectedModel, false);
      return;
    }
    state.isOverlay = true;
    $('btn-overlay-reps').classList.add('active-toggle');
    $('selected-model-title').textContent = `${state.dataset.short_name} — 대표 20개 중첩`;
    $('selected-model-tag').textContent = 'Ensemble Overlay';
    syncOverlayLoop();

    showLoading('대표 구조 중첩 로드 중...');
    try {
      const activeReps = getActiveReps();
      const resolvedReps = await Promise.all(
        activeReps.map(async (r) => {
          if (!state.swappedContext && !state.dataset.modular_parts) return r;
          const url = await getModelPdbUrl(state.dataset, {
            id: r.model_id,
            clusterA: r.frame_A,
            clusterB: r.frame_B,
          });
          return { ...r, pdb_url: url };
        })
      );
      await mainMolstar.loadEnsembleOverlay(
        resolvedReps,
        getActiveDomains(),
        (cur, tot) => showLoading(`대표 구조 중첩 로드 중 (${cur}/${tot})...`)
      );
    } catch (err) {
      console.error('Overlay error:', err);
    } finally {
      hideLoading();
    }
  }

  // ---- Explorer Plots ----

  function renderExplorerPlots() {
    if (!state.spatial || state.activeTab !== 'explorer') return;
    const models = state.filteredModels;
    const sg = state.spatial.meta.sg_local;

    state.spatialHits = window.DashboardPlots.drawSpatialPlot($('canvas-spatial'), models, sg, {
      cdrMode: state.cdrMode,
      proj: state.proj,
      showKde: state.showKde,
      showContour: state.showContour,
      sigma: state.sigma,
      selectedId: state.selectedModel?.id || null,
      highlightMetric: getActiveMetric(),
    });

    const pairVals = [], armAVals = [], armBVals = [], dihVals = [];
    const pairPairs = [], dihPairs = [];

    for (const m of models) {
      const met = window.DashboardPlots.computeModelMetrics(m, sg, state.cdrMode);
      pairVals.push(met.pairDist);
      armAVals.push(met.armA);
      armBVals.push(met.armB);
      dihVals.push(met.dihedral);
      pairPairs.push({ val: met.pairDist, model: m });
      if (met.dihedral !== null) dihPairs.push({ val: met.dihedral, model: m });
    }

    const selMet = state.selectedModel
      ? window.DashboardPlots.computeModelMetrics(state.selectedModel, sg, state.cdrMode)
      : null;

    const pStat = meanStd(pairVals);
    const aStat = meanStd(armAVals);
    const bStat = meanStd(armBVals);
    const dStat = meanStd(dihVals);
    $('stat-cdr-dist').textContent = `평균 ${pStat.mean.toFixed(1)} ± ${pStat.std.toFixed(1)} Å`;
    $('stat-arm-dist').textContent = `A ${aStat.mean.toFixed(1)} / B ${bStat.mean.toFixed(1)} Å`;
    $('stat-dihedral').textContent = `평균 ${dStat.mean.toFixed(1)} ± ${dStat.std.toFixed(1)}°`;

    state.densityPairMeta = window.DashboardPlots.drawSmoothDensity(
      $('canvas-hist-pair'),
      [{
        values: pairVals,
        stroke: '#2563eb',
        fillTop: 'rgba(37, 99, 235, 0.28)',
        fillBottom: 'rgba(37, 99, 235, 0.02)',
      }],
      { min: 0, max: 200, selectedVals: [selMet?.pairDist], unit: 'Å', modelsWithVals: pairPairs }
    );

    window.DashboardPlots.drawSmoothDensity(
      $('canvas-hist-arms'),
      [
        {
          values: armAVals,
          stroke: '#6838b8',
          fillTop: 'rgba(104, 56, 184, 0.24)',
          fillBottom: 'rgba(104, 56, 184, 0.02)',
        },
        {
          values: armBVals,
          stroke: '#e68a00',
          fillTop: 'rgba(240, 156, 20, 0.24)',
          fillBottom: 'rgba(240, 156, 20, 0.02)',
        },
      ],
      { min: 20, max: 130, selectedVals: [selMet?.armA, selMet?.armB], unit: 'Å' }
    );

    state.densityDihMeta = window.DashboardPlots.drawSmoothDensity(
      $('canvas-hist-dih'),
      [{
        values: dihVals,
        stroke: '#4f46e5',
        fillTop: 'rgba(79, 70, 229, 0.24)',
        fillBottom: 'rgba(79, 70, 229, 0.02)',
      }],
      { min: 0, max: 180, bandwidth: 9, selectedVals: [selMet?.dihedral], unit: '°', modelsWithVals: dihPairs }
    );
  }

  // ---- Compare Tab (N-Linker Scalable) ----

  const COMPARE_PALETTE = ['#2563eb', '#7c3aed', '#0d9488', '#ea580c', '#e11d48', '#ca8a04'];

  async function renderCompareTab() {
    const allDatasets = state.manifest.datasets;
    if (!state.compareSelectedIds) {
      state.compareSelectedIds = new Set(allDatasets.map((d) => d.id));
    }

    // Render dynamic N-linker toggle chips
    const chipBar = $('compare-chip-bar');
    chipBar.innerHTML = allDatasets.map((ds, idx) => {
      const col = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
      const active = state.compareSelectedIds.has(ds.id);
      return `
        <button class="linker-chip ${active ? 'active' : ''}" data-ds-id="${ds.id}"
          style="${active ? `border-color:${col}; background:${col}10;` : ''}">
          <span class="dot" style="background:${active ? col : '#cbd5e1'}"></span>
          <span>${ds.short_name}</span>
          <span class="rep-badge">${ds.valid_count.toLocaleString()}</span>
        </button>
      `;
    }).join('');

    chipBar.querySelectorAll('.linker-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.dsId;
        if (state.compareSelectedIds.has(id)) {
          if (state.compareSelectedIds.size > 1) state.compareSelectedIds.delete(id);
        } else {
          state.compareSelectedIds.add(id);
        }
        renderCompareTab();
      });
    });

    const activeEntries = allDatasets
      .map((ds, idx) => ({ ds, color: COMPARE_PALETTE[idx % COMPARE_PALETTE.length] }))
      .filter((e) => state.compareSelectedIds.has(e.ds.id));

    const spatialList = await Promise.all(activeEntries.map((e) => getSpatialData(e.ds)));

    const pairSeries = [];
    const armBSeries = [];
    const dihSeries = [];

    activeEntries.forEach((entry, i) => {
      const sp = spatialList[i];
      const pair = [], armB = [], dih = [];
      for (const m of sp.models) {
        const met = window.DashboardPlots.computeModelMetrics(m, sp.meta.sg_local, 'all');
        pair.push(met.pairDist);
        armB.push(met.armB);
        dih.push(met.dihedral);
      }
      pairSeries.push({ values: pair, color: entry.color });
      armBSeries.push({ values: armB, color: entry.color });
      dihSeries.push({ values: dih, color: entry.color });
    });

    window.DashboardPlots.drawCompareOverlay($('cmp-pair-dist'), pairSeries, { min: 0, max: 200, unit: 'Å' });
    window.DashboardPlots.drawCompareOverlay($('cmp-arm-b'), armBSeries, { min: 20, max: 130, unit: 'Å' });
    window.DashboardPlots.drawCompareOverlay($('cmp-dihedral'), dihSeries, { min: 0, max: 180, unit: '°', bandwidth: 9 });

    // Dynamic responsive grid of XY spatial cards (1 card per active linker, shared bounds)
    const grid = $('compare-spatial-grid');
    grid.innerHTML = activeEntries.map((entry) => `
      <div class="card">
        <div class="card-header">
          <span class="card-title" style="display:flex;align-items:center;gap:6px;">
            <span class="dot" style="background:${entry.color}"></span>
            ${entry.ds.short_name} — XY 분포
          </span>
          <span class="rep-badge">${entry.ds.valid_count.toLocaleString()}개</span>
        </div>
        <div class="plot-wrap compare-spatial-wrap">
          <canvas id="cmp-spatial-${entry.ds.id}"></canvas>
        </div>
      </div>
    `).join('');

    const sharedBounds = { minX: -120, maxX: 120, minY: -120, maxY: 120 };
    activeEntries.forEach((entry, i) => {
      const sp = spatialList[i];
      window.DashboardPlots.drawSpatialPlot($(`cmp-spatial-${entry.ds.id}`), sp.models, sp.meta.sg_local, {
        cdrMode: 'all', proj: 'xy', showKde: true, showContour: true, sigma: 8, fixedBounds: sharedBounds,
      });
    });
  }

  // ---- RMSF Tab (3D B-factor Colormap + Compact Sequence Heatmap) ----

  function rmsfToColor(val, minV = 1.0, maxV = 8.0) {
    const stops = [
      [0.0, [59, 105, 168]],   // #3b69a8 (Rigid steel blue)
      [0.5, [248, 250, 252]],  // #f8fafc (Neutral white)
      [1.0, [201, 74, 74]],    // #c94a4a (Flexible crimson red)
    ];
    const t = Math.max(0, Math.min(1, (val - minV) / (maxV - minV)));
    let a = stops[0], b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (t >= stops[i][0] && t <= stops[i + 1][0]) {
        a = stops[i]; b = stops[i + 1]; break;
      }
    }
    const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    const rgb = [0, 1, 2].map((k) => Math.round(a[1][k] + (b[1][k] - a[1][k]) * f));
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return {
      bg: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
      fg: lum > 0.62 ? '#0f172a' : '#ffffff',
    };
  }

  function renderRmsfHeatmap(linkers) {
    const container = $('rmsf-heatmap-container');
    const n = Math.max(...linkers.map((l) => l.per_residue.length));
    const headerRow = `
      <div class="rmsf-hm-row">
        <div class="rmsf-hm-pos" style="text-align:left;">링커</div>
        ${Array.from({ length: n }, (_, i) => `<div class="rmsf-hm-pos">${i + 1}</div>`).join('')}
        <div class="rmsf-hm-pos" style="text-align:right;">평균</div>
      </div>
    `;
    const rows = linkers.map((l) => {
      const cells = l.per_residue.map((r) => {
        const c = rmsfToColor(r.bb_mean_rmsf);
        return `
          <div class="rmsf-hm-cell" style="background:${c.bg}; color:${c.fg};"
               title="${l.name} · Residue ${r.resid} (${r.resname}): 백본 RMSF ${r.bb_mean_rmsf.toFixed(2)} Å">
            <span class="rmsf-hm-aa">${r.aa}</span>
            <span class="rmsf-hm-val">${r.bb_mean_rmsf.toFixed(1)}</span>
          </div>
        `;
      }).join('');
      return `
        <div class="rmsf-hm-row">
          <div class="rmsf-hm-label" title="${l.sequence}">${l.name}</div>
          ${cells}
          <div class="rmsf-hm-avg">${l.mean_rmsf.toFixed(2)} Å</div>
        </div>
      `;
    }).join('');
    container.innerHTML = headerRow + rows;
  }

  const rmsfSlots = [
    { linkerIdx: 0, confIdx: 0, timer: null },
    { linkerIdx: 1, confIdx: 0, timer: null },
  ];

  function stopRmsfPlay(slot) {
    if (rmsfSlots[slot].timer) {
      clearInterval(rmsfSlots[slot].timer);
      rmsfSlots[slot].timer = null;
    }
    const btn = $(`rmsf-play-${slot}`);
    if (btn) {
      btn.textContent = '▶ 재생';
      btn.classList.remove('active-toggle');
    }
  }

  async function loadRmsfSlot(slot, keepCamera = false) {
    const linkers = state.manifest.rmsf_linkers;
    const s = rmsfSlots[slot];
    const linker = linkers[s.linkerIdx] || linkers[0];
    const confs = linker.conformations || [{ id: 'rep', label: '평균 대표', pdb_url: linker.pdb_url }];
    s.confIdx = ((s.confIdx % confs.length) + confs.length) % confs.length;

    $(`rmsf-stat-${slot}`).textContent = `평균 ${linker.mean_rmsf.toFixed(2)} Å`;
    const confSel = $(`rmsf-conf-sel-${slot}`);
    if (confSel.dataset.linkerId !== linker.id) {
      confSel.dataset.linkerId = linker.id;
      confSel.innerHTML = confs.map((c, idx) => `<option value="${idx}">${c.label}</option>`).join('');
    }
    confSel.value = String(s.confIdx);

    if (rmsfMolstars[slot]) {
      await rmsfMolstars[slot].loadRmsfPDB(confs[s.confIdx].pdb_url, [1.0, 8.0], keepCamera);
    }
  }

  async function initRmsfTab() {
    const linkers = state.manifest.rmsf_linkers;
    renderRmsfHeatmap(linkers);

    if (!state.rmsfInitialized) {
      state.rmsfInitialized = true;
      for (let slot = 0; slot < 2; slot++) {
        rmsfSlots[slot].linkerIdx = Math.min(slot, linkers.length - 1);
        const lSel = $(`rmsf-linker-sel-${slot}`);
        lSel.innerHTML = linkers.map((l, idx) => `<option value="${idx}">${l.name}</option>`).join('');
        lSel.value = String(rmsfSlots[slot].linkerIdx);

        lSel.addEventListener('change', (e) => {
          stopRmsfPlay(slot);
          rmsfSlots[slot].linkerIdx = Number(e.target.value);
          rmsfSlots[slot].confIdx = 0;
          loadRmsfSlot(slot, false);
        });
        $(`rmsf-conf-sel-${slot}`).addEventListener('change', (e) => {
          stopRmsfPlay(slot);
          rmsfSlots[slot].confIdx = Number(e.target.value);
          loadRmsfSlot(slot, true);
        });
        $(`rmsf-prev-${slot}`).addEventListener('click', () => {
          stopRmsfPlay(slot);
          rmsfSlots[slot].confIdx -= 1;
          loadRmsfSlot(slot, true);
        });
        $(`rmsf-next-${slot}`).addEventListener('click', () => {
          stopRmsfPlay(slot);
          rmsfSlots[slot].confIdx += 1;
          loadRmsfSlot(slot, true);
        });
        $(`rmsf-play-${slot}`).addEventListener('click', () => {
          if (rmsfSlots[slot].timer) {
            stopRmsfPlay(slot);
            return;
          }
          const btn = $(`rmsf-play-${slot}`);
          btn.textContent = '⏸ 정지';
          btn.classList.add('active-toggle');
          const step = () => {
            rmsfSlots[slot].confIdx += 1;
            loadRmsfSlot(slot, true);
          };
          step();
          rmsfSlots[slot].timer = setInterval(step, 1200);
        });

        rmsfMolstars[slot] = new window.MolstarController(`molstar-rmsf-${slot}`);
        await rmsfMolstars[slot].init();
        await loadRmsfSlot(slot, false);
      }
    }
  }

  // ---- Canvas & Metric Box Interactions ----

  function bindCanvasInteractions() {
    const tooltip = $('plot-tooltip');

    const spatialCanvas = $('canvas-spatial');
    spatialCanvas.addEventListener('mousemove', (e) => {
      const rect = spatialCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      let best = null, bestD = 11;
      for (const h of state.spatialHits) {
        const d = Math.hypot(h.sx - mx, h.sy - my);
        if (d < bestD) { bestD = d; best = h; }
      }
      if (best) {
        tooltip.style.display = 'block';
        tooltip.style.left = `${e.clientX + 12}px`;
        tooltip.style.top = `${e.clientY - 28}px`;
        tooltip.innerHTML = `<strong>${best.id}</strong><br/>Chain ${best.chain}: (${best.x.toFixed(1)}, ${best.y.toFixed(1)}) Å<br/><span style="color:#2563eb;font-weight:600;">클릭하여 Mol*에 로드</span>`;
      } else {
        tooltip.style.display = 'none';
      }
    });
    spatialCanvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
    spatialCanvas.addEventListener('click', (e) => {
      const rect = spatialCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      let best = null, bestD = 14;
      for (const h of state.spatialHits) {
        const d = Math.hypot(h.sx - mx, h.sy - my);
        if (d < bestD) { bestD = d; best = h; }
      }
      if (best) {
        stopPlayback();
        const m = state.filteredModels.find((x) => x.id === best.id);
        if (m) selectModel(m, true);
      }
    });

    // Click anywhere on smooth density curve -> jump to closest structure
    const bindDensityClick = (canvasId, getMeta) => {
      const cv = $(canvasId);
      cv.addEventListener('click', (e) => {
        const meta = getMeta();
        if (!meta || !meta.modelsWithVals.length) return;
        const rect = cv.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const ratio = Math.max(0, Math.min(1, (mx - meta.padL) / meta.pw));
        const targetVal = meta.min + ratio * (meta.max - meta.min);
        let best = null, bestDiff = Infinity;
        for (const item of meta.modelsWithVals) {
          const d = Math.abs(item.val - targetVal);
          if (d < bestDiff) { bestDiff = d; best = item.model; }
        }
        if (best) {
          stopPlayback();
          selectModel(best, true);
        }
      });
    };
    bindDensityClick('canvas-hist-pair', () => state.densityPairMeta);
    bindDensityClick('canvas-hist-dih', () => state.densityDihMeta);

    // Interactive Metric Cards -> live 3D spot-to-spot dashed line on Mol*!
    document.querySelectorAll('.interactive-metric').forEach((card) => {
      const metric = card.dataset.metric;
      card.addEventListener('mouseenter', () => {
        state.hoveredMetric = metric;
        syncOverlayLoop();
      });
      card.addEventListener('mouseleave', () => {
        if (state.hoveredMetric === metric) state.hoveredMetric = null;
        syncOverlayLoop();
      });
      card.addEventListener('click', () => {
        state.pinnedMetric = state.pinnedMetric === metric ? null : metric;
        document.querySelectorAll('.interactive-metric').forEach((c) => {
          const isPinned = c.dataset.metric === state.pinnedMetric;
          c.classList.toggle('pinned', isPinned);
          const hint = c.querySelector('.metric-hint');
          if (hint) hint.textContent = isPinned ? '고정됨' : '3D 보기';
        });
        syncOverlayLoop();
      });
    });
  }

  // ---- UI Events & Bootstrap ----

  function bindUI() {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tab = btn.dataset.tab;
        state.activeTab = tab;
        document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.view-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        if (tab === 'explorer') { renderExplorerPlots(); syncOverlayLoop(); }
        if (tab === 'compare') await renderCompareTab();
        if (tab === 'rmsf') await initRmsfTab();
      });
    });

    $('dataset-select').addEventListener('change', (e) => selectDataset(e.target.value));

    $('filter-a').addEventListener('change', (e) => {
      state.filterA = e.target.value;
      populateFilters();
      applyFilters();
    });
    $('filter-b').addEventListener('change', (e) => {
      state.filterB = e.target.value;
      populateFilters();
      applyFilters();
    });
    $('btn-reset-filter').addEventListener('click', () => {
      state.filterA = 'all';
      state.filterB = 'all';
      populateFilters();
      applyFilters();
    });

    $('color-preset').addEventListener('change', (e) => {
      state.colorPreset = e.target.value;
      $('domain-legend').style.display = state.colorPreset === 'domain' ? 'flex' : 'none';
      if (state.selectedModel && !state.isOverlay) {
        selectModel(state.selectedModel, true);
      }
    });

    document.querySelectorAll('[data-proj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.proj = btn.dataset.proj;
        document.querySelectorAll('[data-proj]').forEach((b) => b.classList.toggle('active-toggle', b === btn));
        renderExplorerPlots();
      });
    });

    $('btn-play-reps').addEventListener('click', togglePlayback);
    $('btn-overlay-reps').addEventListener('click', toggleOverlay);

    $('btn-prev-model').addEventListener('click', () => {
      stopPlayback();
      const idx = state.filteredModels.findIndex((m) => m.id === state.selectedModel?.id);
      if (idx > 0) selectModel(state.filteredModels[idx - 1], true);
    });
    $('btn-next-model').addEventListener('click', () => {
      stopPlayback();
      const idx = state.filteredModels.findIndex((m) => m.id === state.selectedModel?.id);
      if (idx >= 0 && idx < state.filteredModels.length - 1) selectModel(state.filteredModels[idx + 1], true);
    });

    window.addEventListener('resize', () => {
      if (state.activeTab === 'explorer') renderExplorerPlots();
      else if (state.activeTab === 'compare') renderCompareTab();
    });
  }

  // ---- Interactive Visual Guide Modal ----

  const GUIDE_PAGES = {
    explorer: {
      img: 'guide/page1_explorer.jpg',
      items: [
        {
          n: 1, title: '링커 데이터셋 선택',
          desc: '유연/유연(GGGGS/GGGGS) 또는 혼합(GGGGS/GAP...S) 링커 앙상블을 선택하고 각 팔의 링커 서열과 충돌 통과 개수를 확인합니다.',
          box: [0.4, 6.2, 13.0, 15.8],
        },
        {
          n: 2, title: '도메인 교체 & PDB 업로드',
          desc: 'Arm A/B에 1MEL(VHH), 1N8Z(Fab), 1QOK(scFv) 프리셋 또는 사용자 PDB를 업로드하고 연결 잔기(Chain:Res)를 지정한 뒤 [적용]을 누르면 즉시 강체 접합 및 충돌 선별이 실행됩니다.',
          box: [0.4, 23.0, 13.0, 24.5],
        },
        {
          n: 3, title: '프레임 필터',
          desc: '특정 Frame A 또는 Frame B만 선택해 해당 팔이 포함된 충돌 통과 조합만 필터링합니다.',
          box: [0.4, 48.5, 13.0, 11.2],
        },
        {
          n: 4, title: '대표 구조 · 재생 · 중첩',
          desc: '공간적으로 다양한 대표 구조 20개 목록입니다. [▶ 재생]으로 순차 탐색하거나 [중첩]으로 20개 구조를 고정 Fc 위에 한꺼번에 겹쳐 볼 수 있습니다.',
          box: [0.4, 60.8, 13.0, 37.8],
        },
        {
          n: 5, title: '뷰어 툴바 (컬러링 · PDB 저장)',
          desc: '컬러링 모드(도메인별/체인별/이차구조) 전환, 이전/다음 프레임 이동 및 현재 조립된 3D 구조의 .pdb 파일 다운로드를 지원합니다.',
          box: [14.0, 5.5, 65.8, 4.8],
        },
        {
          n: 6, title: '하단 거리·각도 지표 바 (3D 점선 표시)',
          desc: 'A–B 거리, Arm A, Arm B, Binder Angle에 마우스를 올리면 중앙 3D 구조 위에 실제 스팟 간 점선과 각도 축이 실시간 표시되며, 클릭하면 회전 중에도 고정됩니다.',
          box: [14.0, 94.5, 65.8, 5.0],
        },
        {
          n: 7, title: 'CDR 공간 분포 + 2D KDE',
          desc: '고정 Fc 기준 평면 위 양팔 CDR 중심 분포와 밀도입니다. Z(XY)/Y(XZ)/X(YZ) 투영을 전환하고, 점을 클릭하면 해당 PDB가 중앙 3D 뷰어에 바로 열립니다.',
          box: [80.5, 6.2, 19.0, 45.8],
        },
        {
          n: 8, title: '거리 분포 밀도 곡선',
          desc: '도메인 간 거리 및 힌지(SG)–도메인 도달 거리 분포입니다. 곡선 위 원하는 위치 클릭 시 가장 가까운 구조로 즉시 이동합니다.',
          box: [80.5, 53.0, 19.0, 45.8],
        },
      ],
    },
    compare: {
      img: 'guide/page2_compare.jpg',
      items: [
        {
          n: 1, title: '비교 대상 링커 선택 칩',
          desc: '비교할 링커 구성을 클릭해서 켜고 끌 수 있습니다. 추후 새 링커가 추가되면 칩이 자동으로 늘어납니다.',
          box: [0.4, 6.5, 22.0, 5.2],
        },
        {
          n: 2, title: '정규화 거리 밀도 비교',
          desc: '선택된 링커들의 도메인 간 거리 및 Arm B 도달 거리 분포를 동일한 X축과 정규화 밀도로 겹쳐 비교합니다.',
          box: [0.4, 12.5, 23.0, 86.0],
        },
        {
          n: 3, title: '동일 범위 XY 공간 분포',
          desc: '모든 링커 구성을 동일한 좌표 범위([-120, 120] Å)로 나란히 배치해 공간 탐색 범위 차이를 공정하게 비교합니다.',
          box: [24.2, 12.5, 75.0, 86.0],
        },
      ],
    },
    rmsf: {
      img: 'guide/page3_rmsf.png',
      items: [
        {
          n: 1, title: '링커 & 컨포메이션 선택 · 재생',
          desc: '좌/우 뷰어에서 비교할 링커를 각각 고르고, 평균 대표 외 다양한 MD 컨포메이션을 드롭다운·◀/▶·▶ 재생으로 탐색합니다.',
          box: [0.4, 6.0, 99.2, 6.0],
        },
        {
          n: 2, title: '3D RMSF 컬러맵 뷰어',
          desc: '100프레임 백본 정렬 후 계산한 RMSF(Å)를 투톤 컬러로 매핑했습니다. 파랑(1–3 Å)은 리지드·안정, 빨강(5–8 Å)은 유연·큰 변동을 뜻합니다.',
          box: [0.4, 12.2, 99.2, 70.5],
        },
        {
          n: 3, title: '잔기별 백본 RMSF 히트맵',
          desc: '각 잔기(1–15)의 아미노산과 RMSF(Å)를 3D 뷰어와 동일한 1–8 Å 컬러 스케일로 한눈에 비교합니다.',
          box: [0.4, 83.5, 99.2, 15.8],
        },
      ],
    },
  };

  function renderGuidePage(pageKey) {
    const page = GUIDE_PAGES[pageKey] || GUIDE_PAGES.explorer;
    document.querySelectorAll('[data-guide-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.guideTab === pageKey);
    });
    $('guide-img').src = page.img;

    const hotspots = $('guide-hotspots');
    const list = $('guide-list');

    hotspots.innerHTML = page.items.map((it) => `
      <div class="guide-box" data-gnum="${it.n}"
           style="left:${it.box[0]}%; top:${it.box[1]}%; width:${it.box[2]}%; height:${it.box[3]}%;">
        <span class="guide-num">${it.n}</span>
      </div>
    `).join('');

    list.innerHTML = page.items.map((it) => `
      <div class="guide-item" data-gnum="${it.n}">
        <span class="guide-item-num">${it.n}</span>
        <div>
          <div class="guide-item-title">${it.title}</div>
          <div class="guide-item-desc">${it.desc}</div>
        </div>
      </div>
    `).join('');

    const setActive = (n) => {
      hotspots.querySelectorAll('.guide-box').forEach((el) => el.classList.toggle('active', Number(el.dataset.gnum) === n));
      list.querySelectorAll('.guide-item').forEach((el) => el.classList.toggle('active', Number(el.dataset.gnum) === n));
    };

    hotspots.querySelectorAll('.guide-box').forEach((el) => {
      const n = Number(el.dataset.gnum);
      el.addEventListener('mouseenter', () => setActive(n));
      el.addEventListener('click', () => {
        setActive(n);
        const item = list.querySelector(`.guide-item[data-gnum="${n}"]`);
        if (item) item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
    list.querySelectorAll('.guide-item').forEach((el) => {
      const n = Number(el.dataset.gnum);
      el.addEventListener('mouseenter', () => setActive(n));
      el.addEventListener('click', () => setActive(n));
    });
  }

  function bindGuideModal() {
    const modal = $('guide-modal');
    const open = () => {
      renderGuidePage(state.activeTab);
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
    };
    const close = () => {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    };
    $('btn-open-guide').addEventListener('click', open);
    $('btn-close-guide').addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal.classList.contains('open')) close(); });
    document.querySelectorAll('[data-guide-tab]').forEach((btn) => {
      btn.addEventListener('click', () => renderGuidePage(btn.dataset.guideTab));
    });
  }

  async function boot() {
    bindUI();
    bindCanvasInteractions();
    bindGuideModal();

    showLoading('매니페스트 및 Mol* 초기화 중...');
    state.manifest = await fetchJson('datasets_manifest.json');

    const dsSelect = $('dataset-select');
    dsSelect.innerHTML = state.manifest.datasets
      .map((d) => `<option value="${d.id}">${d.name}</option>`)
      .join('');

    mainMolstar = new window.MolstarController('molstar-container');
    await mainMolstar.init();

    await initSwapperControls();
    await selectDataset(state.manifest.datasets[0].id);
  }

  window.addEventListener('DOMContentLoaded', () => {
    boot().catch((err) => {
      console.error(err);
      showLoading(`초기화 오류: ${err.message}`);
    });
  });
})();

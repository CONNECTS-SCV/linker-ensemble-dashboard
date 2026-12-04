/**
 * MolstarController — Clean wrapper around Mol* (molstar@4.11.0 UMD Viewer)
 * Supports:
 *   - Single structure loading with domain-level coloring (Fc / Linker / VHH / CDR)
 *   - Chain-id and Secondary-structure presets
 *   - 20-Representative Ensemble Superposition Overlay (fixed Fc + translucent arms)
 *   - RMSF B-factor ('uncertainty') colormap visualization
 */
(function (global) {
  'use strict';

  function hexToInt(hex) {
    return parseInt(hex.replace('#', ''), 16);
  }

  /**
   * Build a MolScript AST expression for a chain + residue range or residue list.
   * Mol* accepts plain JS AST objects directly in tryCreateComponentFromExpression.
   */
  function molscriptChainExpr(chainId) {
    return {
      head: { name: 'structure-query.generator.atom-groups' },
      args: {
        'chain-test': {
          head: { name: 'core.rel.eq' },
          args: [
            { head: { name: 'structure-query.atom-property.macromolecular.auth_asym_id' } },
            chainId,
          ],
        },
      },
    };
  }

  function molscriptRangeExpr(chainId, startRes, endRes) {
    return {
      head: { name: 'structure-query.generator.atom-groups' },
      args: {
        'chain-test': {
          head: { name: 'core.rel.eq' },
          args: [
            { head: { name: 'structure-query.atom-property.macromolecular.auth_asym_id' } },
            chainId,
          ],
        },
        'residue-test': {
          head: { name: 'core.rel.in-range' },
          args: [
            { head: { name: 'structure-query.atom-property.macromolecular.auth_seq_id' } },
            startRes,
            endRes,
          ],
        },
      },
    };
  }

  function molscriptResidueListExpr(chainId, residues) {
    return {
      head: { name: 'structure-query.generator.atom-groups' },
      args: {
        'chain-test': {
          head: { name: 'core.rel.eq' },
          args: [
            { head: { name: 'structure-query.atom-property.macromolecular.auth_asym_id' } },
            chainId,
          ],
        },
        'residue-test': {
          head: { name: 'core.set.has' },
          args: [
            { head: { name: 'core.type.set' }, args: residues },
            { head: { name: 'structure-query.atom-property.macromolecular.auth_seq_id' } },
          ],
        },
      },
    };
  }

  class MolstarController {
    constructor(containerId, options = {}) {
      this.containerId = containerId;
      this.options = options;
      this.viewer = null;
      this.plugin = null;
      this.controlsVisible = false;
      this.currentUrl = null;
      this.currentPreset = 'domain';
      this.isOverlay = false;
      this.loadingSeq = 0;
    }

    async init() {
      const container = document.getElementById(this.containerId);
      if (!container) throw new Error(`Container #${this.containerId} not found`);
      if (!global.molstar || !global.molstar.Viewer) {
        throw new Error('Mol* library not loaded (check network/CDN)');
      }

      this.viewer = await global.molstar.Viewer.create(container, {
        layoutIsExpanded: false,
        layoutShowControls: false,
        layoutShowRemoteState: false,
        layoutShowSequence: false,
        layoutShowLog: false,
        layoutShowLeftPanel: false,
        viewportShowExpand: false,
        viewportShowSelectionMode: false,
        viewportShowAnimation: false,
        viewportShowSettings: false,
        collapseLeftPanel: true,
        collapseRightPanel: true,
        ...this.options,
      });

      this.plugin = this.viewer.plugin;
      this.setBackground(0xffffff);
      return this;
    }

    /**
     * Project a 3D PDB world coordinate [x, y, z] to 2D CSS pixel coords on the Mol* canvas.
     */
    projectWorldToScreen(worldPt, cssWidth, cssHeight) {
      try {
        const cam = this.plugin && this.plugin.canvas3d && this.plugin.canvas3d.camera;
        if (!cam || !cam.projectionView) return null;
        const pv = cam.projectionView;
        const [x, y, z] = worldPt;
        const clipX = pv[0] * x + pv[4] * y + pv[8] * z + pv[12];
        const clipY = pv[1] * x + pv[5] * y + pv[9] * z + pv[13];
        const clipW = pv[3] * x + pv[7] * y + pv[11] * z + pv[15];
        if (clipW <= 1e-4) return null;
        const ndcX = clipX / clipW;
        const ndcY = clipY / clipW;
        return {
          x: (ndcX * 0.5 + 0.5) * cssWidth,
          y: (1 - (ndcY * 0.5 + 0.5)) * cssHeight,
        };
      } catch {
        return null;
      }
    }

    setBackground(colorInt) {
      try {
        if (this.plugin && this.plugin.canvas3d) {
          this.plugin.canvas3d.setProps({
            renderer: { backgroundColor: colorInt },
          });
        }
      } catch (e) {
        console.warn('Could not set Mol* background:', e);
      }
    }

    toggleControls() {
      this.controlsVisible = !this.controlsVisible;
      if (this.plugin && this.plugin.layout) {
        this.plugin.layout.setProps({ showControls: this.controlsVisible });
      }
      return this.controlsVisible;
    }

    resetCamera() {
      try {
        if (this.plugin && this.plugin.canvas3d) {
          this.plugin.canvas3d.requestCameraReset({ durationMs: 250 });
        }
      } catch (e) {
        console.warn('resetCamera failed:', e);
      }
    }

    async clear() {
      if (!this.plugin) return;
      await this.plugin.clear();
    }

    async _addPart(structure, expr, key, label, colorHex, opts = {}) {
      const { type = 'cartoon', alpha = 1.0, sizeFactor = null } = opts;
      try {
        const comp = await this.plugin.builders.structure.tryCreateComponentFromExpression(
          structure,
          expr,
          key,
          { label }
        );
        if (!comp) return null;
        const typeParams = { alpha };
        if (type === 'cartoon' && sizeFactor !== null) {
          typeParams.sizeFactor = sizeFactor;
        }
        await this.plugin.builders.structure.representation.addRepresentation(comp, {
          type,
          typeParams,
          color: 'uniform',
          colorParams: { value: hexToInt(colorHex) },
        });
        return comp;
      } catch (err) {
        console.warn(`Component ${key} failed:`, err);
        return null;
      }
    }

    async loadSinglePDB(url, domains, preset = 'domain', keepCamera = false, dynamicMeta = null) {
      if (!this.plugin) return;
      const seq = ++this.loadingSeq;
      this.currentUrl = url;
      this.currentPreset = preset;
      this.isOverlay = false;

      const snapshot = keepCamera && this.plugin.canvas3d
        ? this.plugin.canvas3d.camera.getSnapshot()
        : null;

      await this.plugin.clear();
      if (seq !== this.loadingSeq) return;

      const data = await this.plugin.builders.data.download(
        { url, isBinary: false },
        { state: { isGhost: true } }
      );
      if (seq !== this.loadingSeq) return;

      const trajectory = await this.plugin.builders.structure.parseTrajectory(data, 'pdb');
      const model = await this.plugin.builders.structure.createModel(trajectory);
      const structure = await this.plugin.builders.structure.createStructure(model);

      if (preset === 'domain' && dynamicMeta) {
        const { metaA, metaB } = dynamicMeta;
        // Fixed Fc scaffold
        await this._addPart(structure, molscriptRangeExpr('A', metaA.fcStart, metaA.fcStart + 227), 'fc_A', 'Fc A', '#94a3b8');
        await this._addPart(structure, molscriptRangeExpr('B', metaB.fcStart, metaB.fcStart + 227), 'fc_B', 'Fc B', '#64748b');
        // Linkers
        await this._addPart(structure, molscriptRangeExpr('A', metaA.linkerStart, metaA.linkerStart + 13), 'linker_A', 'Linker A', '#d97706', { type: 'cartoon', sizeFactor: 0.27 });
        await this._addPart(structure, molscriptRangeExpr('B', metaB.linkerStart, metaB.linkerStart + 13), 'linker_B', 'Linker B', '#ea580c', { type: 'cartoon', sizeFactor: 0.27 });
        // Arm A main + companion chains (e.g. scFv/Fab VL)
        if (metaA.domLen > 0) {
          await this._addPart(structure, molscriptRangeExpr('A', 1, metaA.domLen), 'dom_A', 'Arm A', '#0d9488');
        }
        for (const ch of (metaA.companionChainIds || [])) {
          await this._addPart(structure, molscriptRangeExpr(ch, 1, 9999), `dom_A_${ch}`, `Arm A (${ch})`, '#0284c7');
        }
        // Arm B main + companion chains
        if (metaB.domLen > 0) {
          await this._addPart(structure, molscriptRangeExpr('B', 1, metaB.domLen), 'dom_B', 'Arm B', '#e11d48');
        }
        for (const ch of (metaB.companionChainIds || [])) {
          await this._addPart(structure, molscriptRangeExpr(ch, 1, 9999), `dom_B_${ch}`, `Arm B (${ch})`, '#db2777');
        }
      } else if (preset === 'domain' && domains) {
        const fcA = domains.fc_A || domains.scaffold_Fc;
        const fcB = domains.fc_B || domains.scaffold_Fc;
        // Fixed Fc scaffold (both chains)
        await this._addPart(
          structure,
          molscriptRangeExpr('A', fcA.start, fcA.end),
          'fc_A', 'Fc Chain A', '#94a3b8'
        );
        await this._addPart(
          structure,
          molscriptRangeExpr('B', fcB.start, fcB.end),
          'fc_B', 'Fc Chain B', '#64748b'
        );
        // Linkers (slightly thicker than Mol* default 0.20)
        await this._addPart(
          structure,
          molscriptRangeExpr('A', domains.linker_A.start, domains.linker_A.end),
          'linker_A', 'Linker A', '#d97706',
          { type: 'cartoon', sizeFactor: 0.27 }
        );
        await this._addPart(
          structure,
          molscriptRangeExpr('B', domains.linker_B.start, domains.linker_B.end),
          'linker_B', 'Linker B', '#ea580c',
          { type: 'cartoon', sizeFactor: 0.27 }
        );
        // Arm A & Arm B Domain Backbones (Arm A: pastel lavender #cfc2f0, Arm B: pastel cream-yellow #fde68a)
        await this._addPart(
          structure,
          molscriptRangeExpr('A', domains.domain_A.start, domains.domain_A.end),
          'dom_A', 'Domain A', '#cfc2f0'
        );
        await this._addPart(
          structure,
          molscriptRangeExpr('B', domains.domain_B.start, domains.domain_B.end),
          'dom_B', 'Domain B', '#fde68a'
        );
        // Partner chains for multi-chain domains (e.g. Fab Light chains: C/D on Arm A, E/F on Arm B)
        for (const ch of ['C', 'D', 'G']) {
          await this._addPart(structure, molscriptChainExpr(ch), `partner_A_${ch}`, `Arm A Partner ${ch}`, '#dcd2f5');
        }
        for (const ch of ['E', 'F', 'H']) {
          await this._addPart(structure, molscriptChainExpr(ch), `partner_B_${ch}`, `Arm B Partner ${ch}`, '#fef0b3');
        }
        // Highlight CDR loops (Arm A: deep royal purple #6838b8, Arm B: rich amber #f09c14)
        if (domains.cdr_A && domains.cdr_A.residues && domains.cdr_A.residues.length) {
          await this._addPart(
            structure,
            molscriptResidueListExpr('A', domains.cdr_A.residues),
            'cdr_A', 'CDR A', '#6838b8',
            { type: 'cartoon', sizeFactor: 0.27 }
          );
        }
        for (const pCdr of (domains.cdr_A_partners || [])) {
          if (pCdr.residues && pCdr.residues.length) {
            await this._addPart(
              structure,
              molscriptResidueListExpr(pCdr.chain, pCdr.residues),
              `cdr_A_${pCdr.chain}`, `CDR A (${pCdr.chain})`, '#6838b8',
              { type: 'cartoon', sizeFactor: 0.27 }
            );
          }
        }
        if (domains.cdr_B && domains.cdr_B.residues && domains.cdr_B.residues.length) {
          await this._addPart(
            structure,
            molscriptResidueListExpr('B', domains.cdr_B.residues),
            'cdr_B', 'CDR B', '#f09c14',
            { type: 'cartoon', sizeFactor: 0.27 }
          );
        }
        for (const pCdr of (domains.cdr_B_partners || [])) {
          if (pCdr.residues && pCdr.residues.length) {
            await this._addPart(
              structure,
              molscriptResidueListExpr(pCdr.chain, pCdr.residues),
              `cdr_B_${pCdr.chain}`, `CDR B (${pCdr.chain})`, '#f09c14',
              { type: 'cartoon', sizeFactor: 0.27 }
            );
          }
        }
      } else {
        const polymer = await this.plugin.builders.structure.tryCreateComponentStatic(structure, 'polymer');
        if (polymer) {
          const colorTheme = preset === 'secondary' ? 'secondary-structure' : 'chain-id';
          await this.plugin.builders.structure.representation.addRepresentation(polymer, {
            type: 'cartoon',
            color: colorTheme,
          });
        }
      }

      if (snapshot && this.plugin.canvas3d) {
        this.plugin.canvas3d.requestCameraReset({ snapshot, durationMs: 0 });
      } else {
        this.resetCamera();
      }
    }

    /**
     * Load all 20 representative structures superposed on the fixed Fc frame.
     * Rep 0 renders solid Fc + solid arms; Reps 1..19 render translucent arms + linkers.
     */
    async loadEnsembleOverlay(reps, domains, onProgress) {
      if (!this.plugin || !reps || !reps.length) return;
      const seq = ++this.loadingSeq;
      this.isOverlay = true;

      await this.plugin.clear();
      if (seq !== this.loadingSeq) return;

      for (let idx = 0; idx < reps.length; idx++) {
        if (seq !== this.loadingSeq) return;
        const rep = reps[idx];
        if (onProgress) onProgress(idx + 1, reps.length);

        const data = await this.plugin.builders.data.download(
          { url: rep.pdb_url, isBinary: false },
          { state: { isGhost: true } }
        );
        if (seq !== this.loadingSeq) return;

        const trajectory = await this.plugin.builders.structure.parseTrajectory(data, 'pdb');
        const model = await this.plugin.builders.structure.createModel(trajectory);
        const structure = await this.plugin.builders.structure.createStructure(model);

        if (idx === 0) {
          const fcA = domains.fc_A || domains.scaffold_Fc;
          const fcB = domains.fc_B || domains.scaffold_Fc;
          // Solid fixed Fc reference once
          await this._addPart(
            structure,
            molscriptRangeExpr('A', fcA.start, fcA.end),
            'fc_ref_A', 'Fc Reference A', '#64748b', { alpha: 0.95 }
          );
          await this._addPart(
            structure,
            molscriptRangeExpr('B', fcB.start, fcB.end),
            'fc_ref_B', 'Fc Reference B', '#475569', { alpha: 0.95 }
          );
        }

        const alpha = idx === 0 ? 0.88 : 0.24;
        await this._addPart(
          structure,
          molscriptRangeExpr('A', domains.domain_A.start, domains.linker_A.end),
          `armA_${idx}`, `Arm A #${idx}`, '#8b5cf6', { alpha }
        );
        await this._addPart(
          structure,
          molscriptRangeExpr('B', domains.domain_B.start, domains.linker_B.end),
          `armB_${idx}`, `Arm B #${idx}`, '#f59e0b', { alpha }
        );
        for (const ch of ['C', 'D']) {
          await this._addPart(structure, molscriptChainExpr(ch), `pA_${ch}_${idx}`, `Arm A Partner`, '#a78bfa', { alpha });
        }
        for (const ch of ['E', 'F']) {
          await this._addPart(structure, molscriptChainExpr(ch), `pB_${ch}_${idx}`, `Arm B Partner`, '#fbbf24', { alpha });
        }
      }

      this.resetCamera();
    }

    /**
     * Load a linker RMSF PDB where B-factor column stores backbone RMSF (Å).
     * Note: Mol* 'uncertainty' theme reverses the list order internally, so we pass
     * [Red -> White -> Blue] so that LOW RMSF (1 Å, Rigid) renders BLUE and HIGH RMSF (8 Å, Flexible) renders RED.
     */
    async loadRmsfPDB(url, domain = [1.0, 8.0], keepCamera = false) {
      if (!this.plugin) return;
      const snapshot = keepCamera && this.plugin.canvas3d
        ? this.plugin.canvas3d.camera.getSnapshot()
        : null;
      await this.plugin.clear();
      const data = await this.plugin.builders.data.download(
        { url, isBinary: false },
        { state: { isGhost: true } }
      );
      const trajectory = await this.plugin.builders.structure.parseTrajectory(data, 'pdb');
      const model = await this.plugin.builders.structure.createModel(trajectory);
      const structure = await this.plugin.builders.structure.createStructure(model);
      const polymer = await this.plugin.builders.structure.tryCreateComponentStatic(structure, 'polymer');
      if (polymer) {
        const colorParams = {
          domain,
          list: {
            kind: 'interpolate',
            colors: [0xc94a4a, 0xf1f5f9, 0x3b69a8],
          },
        };
        await this.plugin.builders.structure.representation.addRepresentation(polymer, {
          type: 'cartoon',
          typeParams: { sizeFactor: 0.28 },
          color: 'uncertainty',
          colorParams,
        });
        await this.plugin.builders.structure.representation.addRepresentation(polymer, {
          type: 'ball-and-stick',
          typeParams: { sizeFactor: 0.2, alpha: 0.9 },
          color: 'uncertainty',
          colorParams,
        });
      }
      if (snapshot && this.plugin.canvas3d) {
        this.plugin.canvas3d.requestCameraReset({ snapshot, durationMs: 0 });
      } else {
        this.resetCamera();
      }
    }
  }

  global.MolstarController = MolstarController;
})(window);

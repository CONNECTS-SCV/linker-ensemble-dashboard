/**
 * DomainSwapper — Client-Side Rigid Grafting, Voxel Clash Screening & PDB Assembly
 *
 * Allows hot-swapping Arm A and/or Arm B with any protein domain PDB (VHH, scFv, Fab, etc.)
 * by specifying an anchor (chain + C-terminal residue). Multi-chain domains (e.g. scFv/Fab
 * Heavy + Light) are rigidly transformed together without breaking inter-chain geometry.
 */
(function (global) {
  'use strict';

  const VDW = { C: 1.7, N: 1.55, O: 1.52, S: 1.8 };

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale(v, s) { return [v[0] * s, v[1] * s, v[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function norm(v) { return Math.hypot(v[0], v[1], v[2]); }
  function normalize(v) {
    const n = norm(v) || 1;
    return [v[0] / n, v[1] / n, v[2] / n];
  }
  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  /**
   * 3x3 orthogonal basis from (N, CA, C): columns [x, y, z]
   * x = unit(CA - N), y = unit(C - N - proj_x), z = x x y
   */
  function backboneBasis(n, ca, c) {
    const x = normalize(sub(ca, n));
    const cn = sub(c, n);
    const y = normalize(sub(cn, scale(x, dot(cn, x))));
    const z = cross(x, y);
    return [x, y, z]; // columns
  }

  /**
   * Compute rotation R (3x3 row-major) and translation t so that
   * p' = R * p + t maps source (N, CA, C) onto target (N, CA, C).
   */
  function rigidTransform(srcN, srcCA, srcC, dstN, dstCA, dstC) {
    const Bsrc = backboneBasis(srcN, srcCA, srcC); // cols
    const Bdst = backboneBasis(dstN, dstCA, dstC); // cols
    // R = Bdst * Bsrc^T (column-vector convention)
    const R = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        R[r][c] = Bdst[0][r] * Bsrc[0][c] + Bdst[1][r] * Bsrc[1][c] + Bdst[2][r] * Bsrc[2][c];
      }
    }
    const rotSrcN = matVec(R, srcN);
    const t = sub(dstN, rotSrcN);
    return { R, t };
  }

  function matVec(R, v) {
    return [
      R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
      R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
      R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
    ];
  }

  function applyTransform(xyz, R, t) {
    const v = matVec(R, xyz);
    return [v[0] + t[0], v[1] + t[1], v[2] + t[2]];
  }

  /**
   * Place an ideal trans-peptide virtual residue (N, CA, C) preceding a target N-terminal (N, CA, C)
   * using NeRF geometry so any C-terminal residue can cleanly form a peptide bond to linker N.
   */
  function placeVirtualPrecedingBackbone(dstN, dstCA, dstC) {
    // Build ideal C_prev from (dstC, dstCA, dstN) with bond N-C = 1.329 A, angle CA-N-C = 121.7 deg, phi = -120 deg
    function nerf(a, b, c, bondLen, bondAngleDeg, dihedralDeg) {
      const bc = normalize(sub(c, b));
      const ab = sub(b, a);
      const n = normalize(cross(ab, bc));
      const m = cross(n, bc);
      const theta = ((180 - bondAngleDeg) * Math.PI) / 180;
      const phi = (dihedralDeg * Math.PI) / 180;
      const d = add(
        add(scale(bc, Math.cos(theta)), scale(m, Math.sin(theta) * Math.cos(phi))),
        scale(n, Math.sin(theta) * Math.sin(phi))
      );
      return add(c, scale(d, bondLen));
    }
    const prevC = nerf(dstC, dstCA, dstN, 1.329, 121.7, -120.0);
    const prevCA = nerf(dstCA, dstN, prevC, 1.525, 116.2, 180.0); // trans omega = 180
    const prevN = nerf(dstN, prevC, prevCA, 1.458, 111.2, 135.0);
    return { N: prevN, CA: prevCA, C: prevC };
  }

  /**
   * Parse heavy atoms from a PDB string.
   */
  function parsePDB(text) {
    const atoms = [];
    const chains = new Map();
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.startsWith('ATOM  ')) continue;
      const alt = raw[16];
      if (alt !== ' ' && alt !== 'A' && alt !== '1') continue;
      const name = raw.slice(12, 16).trim();
      const resname = raw.slice(17, 20).trim();
      const chain = raw[21] || 'A';
      const resid = parseInt(raw.slice(22, 26).trim(), 10);
      const x = parseFloat(raw.slice(30, 38));
      const y = parseFloat(raw.slice(38, 46));
      const z = parseFloat(raw.slice(46, 54));
      let elem = raw.slice(76, 78).trim().toUpperCase();
      if (!elem) elem = name.replace(/[0-9]/g, '').slice(0, 1).toUpperCase();
      if (elem === 'H' || elem === 'D') continue;
      if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(z)) continue;

      atoms.push({
        line: raw.padEnd(80, ' '),
        name,
        resname,
        chain,
        resid,
        elem,
        xyz: [x, y, z],
        r: VDW[elem] || 1.7,
        polar: elem === 'N' || elem === 'O',
      });
      if (!chains.has(chain)) chains.set(chain, new Set());
      chains.get(chain).add(resid);
    }

    const chainSummary = [];
    for (const [ch, rset] of chains.entries()) {
      const sorted = Array.from(rset).sort((a, b) => a - b);
      chainSummary.push({
        chain: ch,
        residues: sorted,
        first: sorted[0],
        last: sorted[sorted.length - 1],
        count: sorted.length,
      });
    }
    return { atoms, chains: chainSummary };
  }

  function findBackboneTriplet(atoms, chain, resid) {
    let N = null, CA = null, C = null;
    for (const a of atoms) {
      if (a.chain === chain && a.resid === resid) {
        if (a.name === 'N') N = a.xyz;
        else if (a.name === 'CA') CA = a.xyz;
        else if (a.name === 'C') C = a.xyz;
      }
    }
    if (!N || !CA || !C) return null;
    return { N, CA, C };
  }

  /**
   * Graft a parsed domain onto a linker's N-terminal residue (resid 125).
   * Returns transformed domain atoms + tip/CDR center in world coords.
   */
  function graftDomainOntoLinker(domainParsed, anchorChain, anchorRes, linkerAtoms, targetChainId, cdrByChain = null) {
    const srcTrip = findBackboneTriplet(domainParsed.atoms, anchorChain, anchorRes);
    if (!srcTrip) {
      throw new Error(`연결 잔기 ${anchorChain}:${anchorRes}에서 N/CA/C 원자를 찾을 수 없습니다.`);
    }

    const linkerFirstRes = Math.min(...linkerAtoms.map((a) => a.resid));
    const dstTrip = findBackboneTriplet(linkerAtoms, linkerAtoms[0].chain, linkerFirstRes);
    if (!dstTrip) {
      throw new Error('링커 N-말단 기준 좌표를 찾을 수 없습니다.');
    }

    const anchorAtom = domainParsed.atoms.find((a) => a.chain === anchorChain && a.resid === anchorRes);
    const linkerFirstAtom = linkerAtoms.find((a) => a.resid === linkerFirstRes);
    const sharedResidue = anchorAtom && linkerFirstAtom && anchorAtom.resname === linkerFirstAtom.resname;

    let tf;
    if (sharedResidue) {
      // Exact shared-residue rigid graft (e.g. VHH Gly125 -> Linker Gly125)
      tf = rigidTransform(srcTrip.N, srcTrip.CA, srcTrip.C, dstTrip.N, dstTrip.CA, dstTrip.C);
    } else {
      // Ideal trans-peptide bond preceding linker N-terminus (works for ANY C-terminal residue, e.g. scFv/Fab Ser)
      const virt = placeVirtualPrecedingBackbone(dstTrip.N, dstTrip.CA, dstTrip.C);
      tf = rigidTransform(srcTrip.N, srcTrip.CA, srcTrip.C, virt.N, virt.CA, virt.C);
    }

    // Transform all domain atoms; drop shared anchor residue if shared
    const primaryAtoms = [];
    const partnerChains = new Map();
    for (const a of domainParsed.atoms) {
      if (sharedResidue && a.chain === anchorChain && a.resid === anchorRes) continue;
      const xyz = applyTransform(a.xyz, tf.R, tf.t);
      const item = { ...a, xyz };
      if (a.chain === anchorChain) {
        primaryAtoms.push(item);
      } else {
        if (!partnerChains.has(a.chain)) partnerChains.set(a.chain, []);
        partnerChains.get(a.chain).push(item);
      }
    }

    // Renumber primary chain residues sequentially from 1..N (works for ANY domain length: 132aa, 227aa, 500aa...)
    const uniqPrimaryRes = Array.from(new Set(primaryAtoms.map((a) => a.resid))).sort((a, b) => a - b);
    const resMap = new Map();
    uniqPrimaryRes.forEach((r, idx) => resMap.set(r, idx + 1));
    const nPrimary = uniqPrimaryRes.length;

    // Renumber linker residues immediately after primary domain: (N+1) .. (N+L)
    const uniqLinkerRes = Array.from(new Set(linkerAtoms.map((a) => a.resid))).sort((a, b) => a - b);
    const linkerResMap = new Map();
    uniqLinkerRes.forEach((r, idx) => linkerResMap.set(r, nPrimary + idx + 1));
    const nLinker = uniqLinkerRes.length;

    // Map CDR residues (explicit IMGT CDRs if provided, otherwise distal tip residues)
    const primaryCdrSet = cdrByChain && cdrByChain[anchorChain] ? new Set(cdrByChain[anchorChain]) : null;
    const mappedPrimary = primaryAtoms.map((a) => ({ ...a, outChain: targetChainId, outResid: resMap.get(a.resid) }));
    const mappedLinker = linkerAtoms.map((a) => ({ ...a, outChain: targetChainId, outResid: linkerResMap.get(a.resid) }));
    const allMobile = [...mappedPrimary, ...mappedLinker];

    // Partner chains (e.g. Light chain of Fab) get clean unique chain IDs (C/D for Arm A, E/F for Arm B)
    const partnerOutIds = targetChainId === 'A' ? ['C', 'D', 'G'] : ['E', 'F', 'H'];
    let pIdx = 0;
    const partnerGroups = [];
    const cdrPartners = [];
    const cdrCAs = [];

    if (primaryCdrSet) {
      for (const a of mappedPrimary) {
        if (a.name === 'CA' && primaryCdrSet.has(a.resid)) cdrCAs.push(a.xyz);
      }
    }

    for (const [srcCh, list] of partnerChains.entries()) {
      const outCh = partnerOutIds[pIdx++] || 'Z';
      const mapped = list.map((a) => ({ ...a, outChain: outCh, outResid: a.resid }));
      partnerGroups.push({ chain: outCh, atoms: mapped });
      allMobile.push(...mapped);
      if (cdrByChain && cdrByChain[srcCh] && cdrByChain[srcCh].length) {
        const pCdrSet = new Set(cdrByChain[srcCh]);
        cdrPartners.push({ chain: outCh, residues: cdrByChain[srcCh] });
        for (const a of mapped) {
          if (a.name === 'CA' && pCdrSet.has(a.resid)) cdrCAs.push(a.xyz);
        }
      }
    }

    // Compute CDR center (exact IMGT CDR CA mean if available, else distal top-25% tip)
    let cdrPrimary = [];
    const centerWorld = [0, 0, 0];
    if (primaryCdrSet && cdrCAs.length > 0) {
      cdrPrimary = Array.from(primaryCdrSet).map((r) => resMap.get(r)).filter((r) => r !== undefined);
      for (const p of cdrCAs) {
        centerWorld[0] += p[0];
        centerWorld[1] += p[1];
        centerWorld[2] += p[2];
      }
      centerWorld[0] /= cdrCAs.length;
      centerWorld[1] /= cdrCAs.length;
      centerWorld[2] /= cdrCAs.length;
    } else {
      const anchorPos = dstTrip.CA;
      const allCA = [];
      for (const a of mappedPrimary) {
        if (a.name === 'CA') allCA.push({ xyz: a.xyz, outResid: a.outResid, d: norm(sub(a.xyz, anchorPos)) });
      }
      for (const pg of partnerGroups) {
        for (const a of pg.atoms) {
          if (a.name === 'CA') allCA.push({ xyz: a.xyz, outResid: null, d: norm(sub(a.xyz, anchorPos)) });
        }
      }
      allCA.sort((u, v) => v.d - u.d);
      const tipCount = Math.max(8, Math.min(33, Math.ceil(allCA.length * 0.25)));
      const tipSlice = allCA.slice(0, tipCount);
      cdrPrimary = tipSlice.map((t) => t.outResid).filter((r) => r !== null);
      for (const t of tipSlice) {
        centerWorld[0] += t.xyz[0];
        centerWorld[1] += t.xyz[1];
        centerWorld[2] += t.xyz[2];
      }
      if (tipSlice.length) {
        centerWorld[0] /= tipSlice.length;
        centerWorld[1] /= tipSlice.length;
        centerWorld[2] /= tipSlice.length;
      }
    }

    return {
      primaryAtoms: mappedPrimary,
      linkerAtoms: mappedLinker,
      partnerGroups,
      allMobile,
      centerWorld,
      cdrPrimary,
      cdrPartners,
      domainStart: 1,
      domainEnd: nPrimary,
      linkerStart: nPrimary + 1,
      linkerEnd: nPrimary + nLinker,
      fcStart: nPrimary + nLinker + 1,
      fcEnd: nPrimary + nLinker + 228,
    };
  }

  /**
   * Fast 3D Voxel Grid (3.6 Å cell) for O(N) heavy-atom clash screening
   */
  class VoxelGrid {
    constructor(atoms, cellSize = 3.6) {
      this.cell = cellSize;
      this.map = new Map();
      for (let i = 0; i < atoms.length; i++) {
        const a = atoms[i];
        const k = this._key(a.xyz[0], a.xyz[1], a.xyz[2]);
        let bucket = this.map.get(k);
        if (!bucket) { bucket = []; this.map.set(k, bucket); }
        bucket.push(a);
      }
    }

    _key(x, y, z) {
      const ix = Math.floor(x / this.cell);
      const iy = Math.floor(y / this.cell);
      const iz = Math.floor(z / this.cell);
      return `${ix},${iy},${iz}`;
    }

    hasClash(queryAtoms, overlapCutoff = 0.55, maxAllowed = 0) {
      let clashes = 0;
      for (let q = 0; q < queryAtoms.length; q++) {
        const a = queryAtoms[q];
        const ix = Math.floor(a.xyz[0] / this.cell);
        const iy = Math.floor(a.xyz[1] / this.cell);
        const iz = Math.floor(a.xyz[2] / this.cell);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              const bucket = this.map.get(`${ix + dx},${iy + dy},${iz + dz}`);
              if (!bucket) continue;
              for (let j = 0; j < bucket.length; j++) {
                const b = bucket[j];
                const d = norm(sub(a.xyz, b.xyz));
                if (a.polar && b.polar && d >= 2.5) continue;
                if (a.r + b.r - d >= overlapCutoff) {
                  clashes++;
                  if (clashes > maxAllowed) return true;
                }
              }
            }
          }
        }
      }
      return false;
    }
  }

  function formatAtomLine(a, serial) {
    const chain = a.outChain || a.chain;
    const resid = a.outResid !== undefined ? a.outResid : a.resid;
    const line = a.line.padEnd(80, ' ');
    const coords = a.xyz.map((v) => v.toFixed(3).padStart(8, ' ')).join('');
    return (
      line.slice(0, 6) +
      String(serial).padStart(5, ' ') +
      line.slice(11, 21) +
      chain +
      String(resid).padStart(4, ' ') +
      line.slice(26, 30) +
      coords +
      line.slice(54, 72) +
      chain.padEnd(4, ' ') +
      line.slice(76)
    ).trimEnd();
  }

  function buildCombinedPDB(armA, armB, fcAText, fcBText) {
    const lines = [];
    let serial = 1;
    const writeAtoms = (arr) => {
      for (const a of arr) lines.push(formatAtomLine(a, serial++));
    };
    const writeFcShifted = (rawText, fcStart) => {
      const fcOffset = fcStart - 139;
      for (const l of rawText.split(/\r?\n/)) {
        if (!l.startsWith('ATOM  ')) continue;
        const oldRes = parseInt(l.slice(22, 26).trim(), 10);
        const newRes = oldRes + fcOffset;
        lines.push(
          (l.slice(0, 6) + String(serial++).padStart(5, ' ') + l.slice(11, 22) + String(newRes).padStart(4, ' ') + l.slice(26)).trimEnd()
        );
      }
    };

    // Chain A: Domain A + Linker A + Fc A
    writeAtoms(armA.primaryAtoms);
    writeAtoms(armA.linkerAtoms);
    writeFcShifted(fcAText, armA.fcStart);
    lines.push('TER');

    // Chain B: Domain B + Linker B + Fc B
    writeAtoms(armB.primaryAtoms);
    writeAtoms(armB.linkerAtoms);
    writeFcShifted(fcBText, armB.fcStart);
    lines.push('TER');

    // Partner chains (e.g. Light chains of Fab)
    for (const pg of armA.partnerGroups) {
      writeAtoms(pg.atoms);
      lines.push('TER');
    }
    for (const pg of armB.partnerGroups) {
      writeAtoms(pg.atoms);
      lines.push('TER');
    }
    lines.push('END');
    return lines.join('\n') + '\n';
  }

  function worldToLocal(worldPt, origin, basis) {
    const d = sub(worldPt, origin);
    // basis columns: basis[row][col]
    return [
      d[0] * basis[0][0] + d[1] * basis[1][0] + d[2] * basis[2][0],
      d[0] * basis[0][1] + d[1] * basis[1][1] + d[2] * basis[2][1],
      d[0] * basis[0][2] + d[1] * basis[1][2] + d[2] * basis[2][2],
    ];
  }

  global.DomainSwapper = {
    parsePDB,
    graftDomainOntoLinker,
    VoxelGrid,
    buildCombinedPDB,
    worldToLocal,
  };
})(window);

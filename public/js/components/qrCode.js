// Pure-JS ISO/IEC 18004 Byte-Mode QR Code SVG generator (Error Correction Level L, Versions 1..5)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ res[0];
    for (let i = 0; i < ecLen - 1; i += 1) res[i] = res[i + 1];
    res[ecLen - 1] = 0;
    for (let i = 0; i < ecLen; i += 1) res[i] ^= gfMul(gen[i + 1], factor);
  }
  return res;
}

// Version specs (1..5) for Level L: [version, totalDataBytes, ecBytes, alignmentCenters]
const VERSION_SPECS = [
  [1, 19, 7, []],
  [2, 34, 10, [6, 18]],
  [3, 55, 15, [6, 22]],
  [4, 80, 20, [6, 26]],
  [5, 108, 26, [6, 30]],
];

// Precomputed 15-bit BCH(15,5) + mask 0x5412 format strings for EC Level L (01) and masks 0..7
const FORMAT_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

function encodeBytes(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const spec = VERSION_SPECS.find(([, total]) => bytes.length + 2 <= total);
  if (!spec) throw new Error('QR payload exceeds version 5 capacity');
  const [version, totalData, ecLen, align] = spec;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx += 1;
  }

  const dataWords = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) val = (val << 1) | bits[i * 8 + b];
    dataWords[i] = val;
  }
  const ecWords = rsRemainder(dataWords, ecLen);
  const allCodewords = new Uint8Array(totalData + ecLen);
  allCodewords.set(dataWords, 0);
  allCodewords.set(ecWords, totalData);

  return { version, align, codewords: allCodewords };
}

function buildMatrix(text) {
  const { version, align, codewords } = encodeBytes(text);
  const n = 17 + version * 4;
  const grid = Array.from({ length: n }, () => new Int8Array(n)); // 0=empty, 1=white, 2=black
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setFixed = (r, c, dark) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      grid[r][c] = dark ? 2 : 1;
      reserved[r][c] = 1;
    }
  };

  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inBox && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFixed(r, c, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === n - 7) || (ar === n - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Dark module & reserve format info areas
  setFixed(n - 8, 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i += 1) {
    if (!reserved[8][n - 1 - i]) reserved[8][n - 1 - i] = 1;
    if (!reserved[n - 1 - i][8]) reserved[n - 1 - i][8] = 1;
  }

  // Place data + EC bits in zig-zag
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let col = n - 1;
  let upward = true;
  while (col > 0) {
    if (col === 6) col -= 1;
    for (let step = 0; step < n; step += 1) {
      const row = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[row][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        grid[row][c] = bit ? 2 : 1;
      }
    }
    col -= 2;
    upward = !upward;
  }

  // Evaluate all 8 masks
  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2 + (r * c) % 3) === 0,
    (r, c) => (((r * c) % 2 + (r * c) % 3) % 2) === 0,
    (r, c) => (((r + c) % 2 + (r * c) % 3) % 2) === 0,
  ];

  let bestScore = Infinity;
  let bestGrid = null;

  for (let m = 0; m < 8; m += 1) {
    const candidate = grid.map((row, r) =>
      row.map((cell, c) => (reserved[r][c] ? cell === 2 : (maskFns[m](r, c) ? cell !== 2 : cell === 2)))
    );

    const fmt = FORMAT_L[m];
    const fmtBit = (i) => ((fmt >>> i) & 1) === 1;
    for (let i = 0; i < 6; i += 1) candidate[8][i] = fmtBit(14 - i);
    candidate[8][7] = fmtBit(8);
    candidate[8][8] = fmtBit(7);
    candidate[7][8] = fmtBit(6);
    for (let i = 0; i < 6; i += 1) candidate[5 - i][8] = fmtBit(5 - i);
    for (let i = 0; i < 7; i += 1) candidate[n - 1 - i][8] = fmtBit(14 - i);
    for (let i = 0; i < 8; i += 1) candidate[8][n - 8 + i] = fmtBit(7 - i);

    let score = 0;
    // Penalty 1 & 3 approximation + full balance score
    for (let r = 0; r < n; r += 1) {
      let runLen = 1;
      for (let c = 1; c < n; c += 1) {
        if (candidate[r][c] === candidate[r][c - 1]) runLen += 1;
        else {
          if (runLen >= 5) score += runLen - 2;
          runLen = 1;
        }
      }
      if (runLen >= 5) score += runLen - 2;
    }
    for (let c = 0; c < n; c += 1) {
      let runLen = 1;
      for (let r = 1; r < n; r += 1) {
        if (candidate[r][c] === candidate[r - 1][c]) runLen += 1;
        else {
          if (runLen >= 5) score += runLen - 2;
          runLen = 1;
        }
      }
      if (runLen >= 5) score += runLen - 2;
    }
    for (let r = 0; r < n - 1; r += 1) {
      for (let c = 0; c < n - 1; c += 1) {
        const v = candidate[r][c];
        if (v === candidate[r][c + 1] && v === candidate[r + 1][c] && v === candidate[r + 1][c + 1]) {
          score += 3;
        }
      }
    }
    let darkCount = 0;
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (candidate[r][c]) darkCount += 1;
    score += Math.floor(Math.abs((darkCount * 100) / (n * n) - 50) / 5) * 10;

    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

export function renderQrSvg(text, size = 176) {
  try {
    const matrix = buildMatrix(text);
    const n = matrix.length;
    const pad = 3;
    const view = n + pad * 2;
    let paths = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (matrix[r][c]) {
          paths += `<rect x="${c + pad}" y="${r + pad}" width="1" height="1"/>`;
        }
      }
    }
    return `
      <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges" role="img" aria-label="QR Code for ${text.replace(/"/g, '')}">
        <rect width="${view}" height="${view}" fill="#FFFFFF" rx="2"/>
        <g fill="#0B0B0F">${paths}</g>
      </svg>
    `;
  } catch {
    return `<div style="padding:16px;font-size:12px;color:var(--cm-text-muted);">QR unavailable for this URL length</div>`;
  }
}

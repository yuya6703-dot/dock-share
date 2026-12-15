/* ============================================================================
 * 生の DEFLATE（RFC 1951）を展開する
 * ---------------------------------------------------------------------------
 * ブラウザの DecompressionStream は、iPhone の Safari（と LINE などの中のブラウザ）で
 * 版によって使えず、共有リンクが開けなかった。どのブラウザでも同じに動くよう、ここで展開する。
 * 作りは zlib の作者による参照実装 puff.c と同じ（1 ビットずつ読む正準ハフマン符号の復号）。
 *
 * 信頼できない入力なので:
 *   - 出力が maxOutput を超えそうになったら止める（圧縮爆弾）
 *   - 入力が途中で終わる・ありえない符号・距離は InflateError で止める（無限ループにならない）
 * ========================================================================= */

const MAX_BITS = 15;
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** 符号長の符号の、長さが並ぶ順 */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** 壊れた入力（reason: truncated / too-large / bad-data） */
export class InflateError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'InflateError';
    this.reason = reason;
  }
}

/** 符号長の並びから、復号用の表（長さごとの数と、長さ順の記号）を作る */
function huffman(lengths) {
  const counts = new Uint16Array(MAX_BITS + 1);
  for (const length of lengths) counts[length] += 1;
  counts[0] = 0;
  const offsets = new Uint16Array(MAX_BITS + 2);
  for (let length = 1; length <= MAX_BITS; length += 1) offsets[length + 1] = offsets[length] + counts[length];
  const symbols = new Uint16Array(lengths.length);
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    if (lengths[symbol]) symbols[offsets[lengths[symbol]]++] = symbol;
  }
  return { counts, symbols };
}

let fixedTables = null;
function fixed() {
  if (!fixedTables) {
    const literal = new Uint8Array(288);
    literal.fill(8, 0, 144);
    literal.fill(9, 144, 256);
    literal.fill(7, 256, 280);
    literal.fill(8, 280, 288);
    fixedTables = { literal: huffman(literal), distance: huffman(new Uint8Array(30).fill(5)) };
  }
  return fixedTables;
}

/**
 * input（Uint8Array）を展開して返す。maxOutput バイトを超えるなら InflateError('too-large')
 */
export function inflateRaw(input, maxOutput) {
  let pos = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  let out = new Uint8Array(Math.min(maxOutput, Math.max(1024, input.length * 4)));
  let outLength = 0;

  const fail = (reason) => {
    throw new InflateError(reason);
  };

  /** need ビット（0〜16）を、下位のビットから読む */
  const bits = (need) => {
    while (bitCount < need) {
      if (pos >= input.length) fail('truncated');
      bitBuffer |= input[pos++] << bitCount;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << need) - 1);
    bitBuffer >>>= need;
    bitCount -= need;
    return value;
  };

  const reserve = (extra) => {
    const needed = outLength + extra;
    if (needed <= out.length) return;
    if (needed > maxOutput) fail('too-large');
    let size = out.length * 2;
    while (size < needed) size *= 2;
    const next = new Uint8Array(Math.min(size, maxOutput));
    next.set(out.subarray(0, outLength));
    out = next;
  };

  const decode = (table) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= MAX_BITS; length += 1) {
      code |= bits(1);
      const count = table.counts[length];
      if (code - count < first) return table.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    return fail('bad-data');
  };

  const codes = (literal, distance) => {
    for (;;) {
      let symbol = decode(literal);
      if (symbol < 256) {
        reserve(1);
        out[outLength++] = symbol;
        continue;
      }
      if (symbol === 256) return;
      symbol -= 257;
      if (symbol >= 29) fail('bad-data');
      const length = LENGTH_BASE[symbol] + bits(LENGTH_EXTRA[symbol]);
      const distanceSymbol = decode(distance);
      if (distanceSymbol >= 30) fail('bad-data');
      const back = DIST_BASE[distanceSymbol] + bits(DIST_EXTRA[distanceSymbol]);
      if (back > outLength) fail('bad-data');
      reserve(length);
      for (let i = 0; i < length; i += 1, outLength += 1) out[outLength] = out[outLength - back];
    }
  };

  const stored = () => {
    // 残りのビットを捨てて、バイトの区切りにそろえる
    bitBuffer = 0;
    bitCount = 0;
    if (pos + 4 > input.length) fail('truncated');
    const length = input[pos] | (input[pos + 1] << 8);
    const check = input[pos + 2] | (input[pos + 3] << 8);
    pos += 4;
    if (length !== (~check & 0xffff)) fail('bad-data');
    if (pos + length > input.length) fail('truncated');
    reserve(length);
    out.set(input.subarray(pos, pos + length), outLength);
    outLength += length;
    pos += length;
  };

  const dynamic = () => {
    const literalCount = bits(5) + 257;
    const distanceCount = bits(5) + 1;
    const codeLengthCount = bits(4) + 4;
    if (literalCount > 286 || distanceCount > 30) fail('bad-data');
    const codeLengths = new Uint8Array(19);
    for (let i = 0; i < codeLengthCount; i += 1) codeLengths[CODE_LENGTH_ORDER[i]] = bits(3);
    const codeLengthTable = huffman(codeLengths);
    const total = literalCount + distanceCount;
    const lengths = new Uint8Array(total);
    let index = 0;
    while (index < total) {
      const symbol = decode(codeLengthTable);
      if (symbol < 16) {
        lengths[index++] = symbol;
        continue;
      }
      let value = 0;
      let repeat;
      if (symbol === 16) {
        if (index === 0) fail('bad-data');
        value = lengths[index - 1];
        repeat = 3 + bits(2);
      } else if (symbol === 17) {
        repeat = 3 + bits(3);
      } else {
        repeat = 11 + bits(7);
      }
      if (index + repeat > total) fail('bad-data');
      lengths.fill(value, index, index + repeat);
      index += repeat;
    }
    if (lengths[256] === 0) fail('bad-data');
    codes(huffman(lengths.subarray(0, literalCount)), huffman(lengths.subarray(literalCount)));
  };

  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) stored();
    else if (type === 1) codes(fixed().literal, fixed().distance);
    else if (type === 2) dynamic();
    else fail('bad-data');
  }
  return out.slice(0, outLength);
}

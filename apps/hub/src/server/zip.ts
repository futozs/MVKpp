/**
 * Folyamatos (streamelt) ZIP64 író és olvasó, függőség nélkül.
 *
 * Az éves archívum több GB is lehet: minden bejegyzés ZIP64-es (8 bájtos
 * méretek és eltolások), így se a fájlonkénti, se a teljes 4 GB-os korlát
 * nem számít. A méretek és a CRC az adat UTÁN jönnek (data descriptor),
 * ezért a tartalmat nem kell előre ismerni vagy a memóriában tartani.
 */
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createDeflateRaw, createInflateRaw, crc32 } from "node:zlib";

const MAX32 = 0xffffffff;
const VERSION = 45;
const FLAGS = 0x0808; // bit 3: data descriptor, bit 11: UTF-8 név

type Entry = { name: Buffer; crc: number; size: number; compressed: number; offset: number; time: number; date: number };

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export class ZipWriter {
  private out: Writable;
  private offset = 0;
  private entries: Entry[] = [];

  constructor(out: Writable) {
    this.out = out;
  }

  private write(buf: Buffer): Promise<void> {
    this.offset += buf.length;
    return new Promise((resolve, reject) => {
      this.out.write(buf, (e) => (e ? reject(e) : resolve()));
    });
  }

  /** Egy bejegyzés hozzáadása; a következő csak ennek a végén kezdhető. */
  async add(name: string, source: Readable | Buffer): Promise<{ size: number; compressed: number; crc: number }> {
    const nameBuf = Buffer.from(name, "utf8");
    const { time, date } = dosTime(new Date());
    const offset = this.offset;

    const local = Buffer.alloc(30 + nameBuf.length + 20);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(MAX32, 18);
    local.writeUInt32LE(MAX32, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(20, 28);
    nameBuf.copy(local, 30);
    local.writeUInt16LE(0x0001, 30 + nameBuf.length);
    local.writeUInt16LE(16, 32 + nameBuf.length);
    await this.write(local);

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const measure = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    const sink = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        compressed += chunk.length;
        this.offset += chunk.length;
        if (this.out.write(chunk)) cb();
        else this.out.once("drain", () => cb());
      },
    });
    const input = Buffer.isBuffer(source) ? [source] : source;
    await pipeline(input, measure, createDeflateRaw({ level: 6 }), sink);

    const desc = Buffer.alloc(24);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    desc.writeBigUInt64LE(BigInt(compressed), 8);
    desc.writeBigUInt64LE(BigInt(size), 16);
    await this.write(desc);

    this.entries.push({ name: nameBuf, crc: crc >>> 0, size, compressed, offset, time, date });
    return { size, compressed, crc: crc >>> 0 };
  }

  /** A központi könyvtár és a ZIP64 záró rekordok; utána az `out` lezárható. */
  async finish(): Promise<void> {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46 + e.name.length + 28);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE((3 << 8) | VERSION, 4);
      c.writeUInt16LE(VERSION, 6);
      c.writeUInt16LE(FLAGS, 8);
      c.writeUInt16LE(8, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(MAX32, 20);
      c.writeUInt32LE(MAX32, 24);
      c.writeUInt16LE(e.name.length, 28);
      c.writeUInt16LE(28, 30);
      c.writeUInt32LE((0o100644 << 16) >>> 0, 38);
      c.writeUInt32LE(MAX32, 42);
      e.name.copy(c, 46);
      const x = 46 + e.name.length;
      c.writeUInt16LE(0x0001, x);
      c.writeUInt16LE(24, x + 2);
      c.writeBigUInt64LE(BigInt(e.size), x + 4);
      c.writeBigUInt64LE(BigInt(e.compressed), x + 12);
      c.writeBigUInt64LE(BigInt(e.offset), x + 20);
      await this.write(c);
    }
    const cdSize = this.offset - cdStart;
    const eocd64At = this.offset;
    const tail = Buffer.alloc(56 + 20 + 22);
    tail.writeUInt32LE(0x06064b50, 0);
    tail.writeBigUInt64LE(44n, 4);
    tail.writeUInt16LE((3 << 8) | VERSION, 12);
    tail.writeUInt16LE(VERSION, 14);
    tail.writeBigUInt64LE(BigInt(this.entries.length), 24);
    tail.writeBigUInt64LE(BigInt(this.entries.length), 32);
    tail.writeBigUInt64LE(BigInt(cdSize), 40);
    tail.writeBigUInt64LE(BigInt(cdStart), 48);
    tail.writeUInt32LE(0x07064b50, 56);
    tail.writeBigUInt64LE(BigInt(eocd64At), 64);
    tail.writeUInt32LE(1, 72);
    tail.writeUInt32LE(0x06054b50, 76);
    tail.writeUInt16LE(0xffff, 84);
    tail.writeUInt16LE(0xffff, 86);
    tail.writeUInt32LE(MAX32, 88);
    tail.writeUInt32LE(MAX32, 92);
    await this.write(tail);
  }
}

export type ZipEntry = { name: string; size: number; compressed: number; crc: number; method: number; dataStart: number };

/** A zip bejegyzései a központi könyvtárból (ZIP64-gyel is). */
export async function readZipEntries(file: string): Promise<ZipEntry[]> {
  const fh = await open(file, "r");
  try {
    const { size: fileSize } = await fh.stat();
    const tailLen = Math.min(fileSize, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, fileSize - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error("nem zip fájl (nincs záró rekord)");
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdStart = tail.readUInt32LE(eocd + 16);
    if (cdStart === MAX32 || cdSize === MAX32 || count === 0xffff) {
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error("hiányzik a ZIP64 záró rekord");
      const at = Number(tail.readBigUInt64LE(loc + 8));
      const z = Buffer.alloc(56);
      await fh.read(z, 0, 56, at);
      if (z.readUInt32LE(0) !== 0x06064b50) throw new Error("hibás ZIP64 záró rekord");
      count = Number(z.readBigUInt64LE(32));
      cdSize = Number(z.readBigUInt64LE(40));
      cdStart = Number(z.readBigUInt64LE(48));
    }
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdStart);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("hibás központi könyvtár");
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      let compressed = cd.readUInt32LE(p + 20);
      let size = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      let x = p + 46 + nameLen;
      const end = x + extraLen;
      while (x + 4 <= end) {
        const id = cd.readUInt16LE(x);
        const len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (size === MAX32) {
            size = Number(cd.readBigUInt64LE(q));
            q += 8;
          }
          if (compressed === MAX32) {
            compressed = Number(cd.readBigUInt64LE(q));
            q += 8;
          }
          if (offset === MAX32) offset = Number(cd.readBigUInt64LE(q));
        }
        x += 4 + len;
      }
      const lh = Buffer.alloc(30);
      await fh.read(lh, 0, 30, offset);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(`hibás helyi fejléc: ${name}`);
      out.push({ name, size, compressed, crc, method, dataStart: offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28) });
      p = end + commentLen;
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** Egy bejegyzés kicsomagolt tartalma folyamként; a végén a CRC-t is ellenőrzi. */
export function openZipEntry(file: string, e: ZipEntry): Readable {
  if (e.method !== 8 && e.method !== 0) throw new Error(`nem támogatott tömörítés (${e.method}): ${e.name}`);
  const raw: Readable = e.compressed > 0 ? createReadStream(file, { start: e.dataStart, end: e.dataStart + e.compressed - 1 }) : Readable.from([]);
  let crc = 0;
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      cb(null, chunk);
    },
    flush(cb) {
      cb(crc >>> 0 === e.crc && size === e.size ? null : new Error(`sérült bejegyzés (CRC/méret): ${e.name}`));
    },
  });
  const body = e.method === 8 ? raw.pipe(createInflateRaw()) : raw;
  raw.on("error", (err) => check.destroy(err));
  body.on("error", (err) => check.destroy(err));
  return body.pipe(check);
}

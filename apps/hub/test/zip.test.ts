import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { openZipEntry, readZipEntries, ZipWriter } from "../src/server/zip.ts";

const dir = mkdtempSync(join(tmpdir(), "hub-zip-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function text(r: Readable): Promise<string> {
  const parts: Buffer[] = [];
  for await (const c of r) parts.push(c as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

describe("ZipWriter", () => {
  it("visszaolvasható, és a rendszer unzip-je is épnek látja", async () => {
    const file = join(dir, "a.zip");
    const out = createWriteStream(file);
    const zip = new ZipWriter(out);
    const big = Array.from({ length: 20_000 }, (_, i) => `${i},"sor, ""idézettel""",${i * 2}`).join("\n");
    await zip.add("veh_ping/2026-08.csv", Readable.from([big.slice(0, 1000), big.slice(1000)]));
    await zip.add("ures.csv", Buffer.alloc(0));
    await zip.add("ékezet/árvíztűrő.txt", Buffer.from("tükörfúrógép"));
    await zip.finish();
    await new Promise<void>((r) => out.end(r));

    const entries = await readZipEntries(file);
    expect(entries.map((e) => e.name)).toEqual(["veh_ping/2026-08.csv", "ures.csv", "ékezet/árvíztűrő.txt"]);
    expect(await text(openZipEntry(file, entries[0]))).toBe(big);
    expect(await text(openZipEntry(file, entries[1]))).toBe("");
    expect(await text(openZipEntry(file, entries[2]))).toBe("tükörfúrógép");
    if (existsSync("/usr/bin/unzip")) expect(execFileSync("/usr/bin/unzip", ["-tq", file]).toString()).toMatch(/No errors/);
  });
});

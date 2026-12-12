// CodecService's default snapshot check (LLD Part 2 §14.1 step 6; §0.5 S-55): sheets are validated with SheetOtType.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CodecService } from '../../../src/codec/codec-service.js';
import type { CodecJob, CodecPoolLike } from '../../../src/codec/codec-pool.js';
import { noopLogger } from '../../../src/log/logger.js';
import { buildZip } from './zip-builder.js';
import { model, para } from './fodt-helpers.js';
import { workbook } from './fods-helpers.js';

const root = mkdtempSync(join(tmpdir(), 'docex-svc-sheet-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

class FakePool implements CodecPoolLike {
  jobs: CodecJob[] = [];
  constructor(private readonly result: unknown) {}
  run<R>(job: CodecJob): Promise<R> {
    this.jobs.push(job);
    return Promise.resolve(this.result as R);
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** A service with the default snapshot check (no `validateSnapshot` override). */
const make = (result: unknown): CodecService =>
  new CodecService({
    pool: new FakePool(result),
    tmpDir: join(root, `t${String(n++)}`),
    libreoffice: { maxConcurrent: 1, timeoutMs: 1000 },
    maxFileBytes: 1_000_000,
    logger: noopLogger,
    locate: () => Promise.resolve('/fake/soffice'),
  });

const xlsx = (): Uint8Array => buildZip([{ name: 'xl/workbook.xml', data: '<w/>' }]);
const docx = (): Uint8Array => buildZip([{ name: 'word/document.xml', data: '<d/>' }]);
const sheetResult = (snapshot: unknown) => ({ kind: 'sheet' as const, snapshot, findings: [], assetIds: [] });
const textResult = (snapshot: unknown) => ({ kind: 'text' as const, snapshot, findings: [], assetIds: [] });

describe('CodecService.import: the default snapshot check', () => {
  it('accepts a valid sheet snapshot, validated with SheetOtType', async () => {
    const r = await make(sheetResult(workbook({ cells: { '0': { '0': { v: 1 } } } }))).import({ bytes: xlsx(), format: 'xlsx', assetDir: '/a' });
    expect(r.kind).toBe('sheet');
  });

  it('turns an invalid sheet snapshot into CONVERSION_FAILED', async () => {
    const bad = { sheets: [], styles: {} }; // a workbook needs at least one sheet
    await expect(make(sheetResult(bad)).import({ bytes: xlsx(), format: 'xlsx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    const cell = workbook({ cells: { '0': { '0': { v: 1, s: 'undefined-style' } } } });
    await expect(make(sheetResult(cell)).import({ bytes: xlsx(), format: 'xlsx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    await expect(make(sheetResult('not a workbook')).import({ bytes: xlsx(), format: 'xlsx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });

  it('does not let a text snapshot pass as a sheet, or a sheet snapshot as text', async () => {
    await expect(make(sheetResult(model([para('x')]))).import({ bytes: xlsx(), format: 'xlsx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    await expect(make(textResult(workbook())).import({ bytes: docx(), format: 'docx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });

  it('text is unchanged: a valid text snapshot passes and an invalid one is CONVERSION_FAILED', async () => {
    const ok = await make(textResult(model([para('x')]))).import({ bytes: docx(), format: 'docx', assetDir: '/a' });
    expect(ok.kind).toBe('text');
    await expect(make(textResult({ type: 'doc', content: 'nope' })).import({ bytes: docx(), format: 'docx', assetDir: '/a' })).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
  });
});

describe('CodecService.export: a sheet', () => {
  it('passes the model, the kind and the sheet format to the pool', async () => {
    const pool = new FakePool({ bytes: new Uint8Array([1, 2]).buffer });
    const svc = new CodecService({ pool, tmpDir: join(root, 'x'), libreoffice: { maxConcurrent: 1, timeoutMs: 1000 }, maxFileBytes: 10, logger: noopLogger, locate: () => Promise.resolve('/s') });
    const out = await svc.export({ kind: 'sheet', format: 'ods', model: { a: 1 }, assetDir: '/a' });
    expect([...out]).toEqual([1, 2]);
    const job = pool.jobs[0];
    expect(job?.op === 'export' && job.kind === 'sheet' && job.format === 'ods' && job.modelJson).toBe('{"a":1}');
  });
});

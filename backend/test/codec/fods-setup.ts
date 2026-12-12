// Shared setup for the real-LibreOffice sheet tests (V2-02): a CodecService wired to the real mappers,
// the same pair that the compiled thread entry installs (`FormatMapper`).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import type { FileFormat } from '@open-docex/shared/protocol';
import type { Workbook } from '@open-docex/shared/sheet';
import type { CodecJob, CodecPoolLike } from '../../src/codec/codec-pool.js';
import { CodecService } from '../../src/codec/codec-service.js';
import { FormatMapper } from '../../src/codec/codec-thread-entry.js';
import { handleJob } from '../../src/codec/codec-thread.js';
import { createRunner } from '../../src/codec/libreoffice-runner.js';
import { noopLogger } from '../../src/log/logger.js';

export const sheetFixtures = join(import.meta.dirname, '..', 'fixtures', 'sheet');
export const root = mkdtempSync(join(tmpdir(), 'docex-fods-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Runs jobs in this thread with the real mappers (the thread entry does the same in a worker). */
class InProcessPool implements CodecPoolLike {
  readonly runner = createRunner();
  readonly mapper = new FormatMapper();
  run<R>(job: CodecJob): Promise<R> {
    return handleJob(job, { mapper: this.mapper, runner: this.runner }) as Promise<R>;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

export const service = new CodecService({
  pool: new InProcessPool(),
  tmpDir: mkdtempSync(join(root, 'svc-')),
  libreoffice: { maxConcurrent: 2, timeoutMs: 120_000 },
  maxFileBytes: 50 * 1024 * 1024,
  logger: noopLogger,
});

export const readFixture = (...path: string[]): Uint8Array => new Uint8Array(readFileSync(join(sheetFixtures, ...path)));

export function importFixture(path: string[], format: FileFormat) {
  return service.import({ bytes: readFixture(...path), format, assetDir: join(root, 'assets') });
}

/** The workbook with sheet and style ids replaced by what they stand for, so two imports can be compared. */
export function normalise(wb: Workbook): unknown {
  const canon = (id: string): string => JSON.stringify(wb.styles[id]);
  return {
    sheets: wb.sheets.map((s, i) => ({
      ...s,
      id: `sheet${String(i + 1)}`,
      order: i,
      cells: Object.fromEntries(
        Object.entries(s.cells).map(([r, cols]) => [r, Object.fromEntries(Object.entries(cols).map(([c, cell]) => [c, { ...cell, ...(cell.s === undefined ? {} : { s: canon(cell.s) }) }]))]),
      ),
    })),
  };
}

export const lo = process.env['OPEN_DOCEX_LO_TESTS'] === '1';

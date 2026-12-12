// The real `CodecService` for tests that need both mappers without a worker thread or a compiled
// build: the in-process pool of `in-process-pool.ts` has only the FodtMapper, so it cannot open an
// xlsx or ods. This one runs the thread entry's `FormatMapper` (FodtMapper for docx and odt,
// FodsMapper for xlsx and ods) in the calling thread, with the real LibreOffice runner.
import type { CodecJob, CodecPoolLike } from '../../../src/codec/codec-pool.js';
import { CodecService } from '../../../src/codec/codec-service.js';
import { FormatMapper } from '../../../src/codec/codec-thread-entry.js';
import { handleJob } from '../../../src/codec/codec-thread.js';
import { createRunner } from '../../../src/codec/libreoffice-runner.js';
import type { WiredCodec } from '../../../src/core/core-entry.js';
import type { CoreServiceContext } from '../../../src/core/core-runtime.js';
import { tmpRoot } from '../../../src/persistence/layout.js';

/** Runs codec jobs in this thread with the thread entry's mapper. */
export class FormatPool implements CodecPoolLike {
  readonly #runner = createRunner();
  readonly #mapper = new FormatMapper();
  run<R>(job: CodecJob): Promise<R> {
    return handleJob(job, { mapper: this.#mapper, runner: this.#runner }) as Promise<R>;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** The real `CodecService` over a {@link FormatPool}, configured like `createCoreWiring` does. */
export function realFormatCodec(c: CoreServiceContext): WiredCodec {
  return new CodecService({
    pool: new FormatPool(),
    tmpDir: tmpRoot(c.config.dataDir),
    libreoffice: c.config.libreoffice,
    maxFileBytes: c.config.limits.maxFileBytes,
    logger: c.logger,
  });
}

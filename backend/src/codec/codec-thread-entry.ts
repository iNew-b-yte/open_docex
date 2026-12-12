/**
 * The codec worker-thread entry (LLD Part 2 §14.1, §0 S-43, S-55). `CodecPool` starts this file as
 * a `Worker`; it installs a mapper that picks {@link FodtMapper} for docx and odt and
 * {@link FodsMapper} for xlsx and ods by format, and listens for jobs. Nothing else runs here.
 *
 * @module
 */
import { isMainThread } from 'node:worker_threads';
import type { FileFormat } from '@open-docex/shared/protocol';
import { startCodecThread, type CodecMapper } from './codec-thread.js';
import { FodsMapper } from './fods-mapper.js';
import { FodtMapper } from './fodt-mapper.js';

const isSheetFormat = (format: FileFormat): boolean => format === 'xlsx' || format === 'ods';

/** Sends each job to the text or the sheet mapper by its file format. */
export class FormatMapper implements CodecMapper {
  constructor(
    private readonly text: CodecMapper = new FodtMapper(),
    private readonly sheet: CodecMapper = new FodsMapper(),
  ) {}

  import(i: Parameters<CodecMapper['import']>[0]): ReturnType<CodecMapper['import']> {
    return (isSheetFormat(i.format) ? this.sheet : this.text).import(i);
  }

  export(i: Parameters<CodecMapper['export']>[0]): ReturnType<CodecMapper['export']> {
    return (isSheetFormat(i.format) ? this.sheet : this.text).export(i);
  }
}

// Only a worker thread listens for jobs; importing this file elsewhere (a test) starts nothing.
if (!isMainThread) startCodecThread(new FormatMapper());

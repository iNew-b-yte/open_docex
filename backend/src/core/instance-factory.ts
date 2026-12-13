/**
 * `DocumentInstanceFactory` (LLD Part 2 §8.3): picks the kind policy for a file format and
 * builds instances in state `LOADING`.
 *
 * @module
 */
import type { DocumentId } from '@open-docex/shared/ids';
import type { DocKind, FileFormat } from '@open-docex/shared/protocol';
import { engineError } from '../errors/engine-error.js';
import type { StorageRef } from '../storage/storage-adapter.js';
import { DocumentInstance, type CoreDeps, type InstanceHooks } from './document-instance.js';
import { sheetKindPolicy, textKindPolicy, type KindPolicy } from './kind-policy.js';

/** Builds document instances. */
export class DocumentInstanceFactory {
  readonly deps: CoreDeps;
  readonly #text: KindPolicy<unknown, unknown>;
  readonly #sheet: KindPolicy<unknown, unknown>;

  constructor(deps: CoreDeps) {
    this.deps = deps;
    const c = deps.config.load.chunk;
    const limits = { textBlocks: c.textBlocks, sheetRows: c.sheetRows, maxBytes: c.maxBytes };
    this.#text = textKindPolicy(limits, deps.config.blankDocument.page);
    // An instance never calls `emptySnapshot()`, so the sheet policy needs no blank definition here.
    this.#sheet = sheetKindPolicy(limits);
  }

  /**
   * The document kind of a file format: `docx` and `odt` are text, `xlsx` and `ods` are sheets.
   *
   * @throws {OpenDocexError} `DOCUMENT_UNSUPPORTED_CONTENT` for any other value, which the
   *   Gateway's checks keep from reaching the Core.
   */
  kindOf(format: FileFormat): DocKind {
    switch (format) {
      case 'docx':
      case 'odt':
        return 'text';
      case 'xlsx':
      case 'ods':
        return 'sheet';
      default:
        throw engineError('DOCUMENT_UNSUPPORTED_CONTENT', { message: 'Unsupported file format.' });
    }
  }

  /** The kind policy for `kind`. */
  policyFor(kind: DocKind): KindPolicy<unknown, unknown> {
    if (kind === 'text') return this.#text;
    if (kind === 'sheet') return this.#sheet;
    throw engineError('DOCUMENT_UNSUPPORTED_CONTENT', { message: 'Unknown document kind.' });
  }

  /** Creates an instance in state `LOADING`. Call `load()` next. */
  create(id: DocumentId, doc: { ref: StorageRef; format: FileFormat }, hooks?: InstanceHooks): DocumentInstance {
    return new DocumentInstance(this.deps, id, doc, this.policyFor(this.kindOf(doc.format)), hooks);
  }
}

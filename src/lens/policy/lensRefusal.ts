/** What a lens refuses to apply or read. A fault in the lens itself, validateNarrowing reports
 *  before anything runs. */
export class LensRefusal extends Error {
  override name = 'LensRefusal';
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

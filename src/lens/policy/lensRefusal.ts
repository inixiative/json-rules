/** A clamp, source or order the lens refuses to apply: validateNarrowing reports it, and at runtime
 *  it is thrown. */
export class LensRefusal extends Error {
  override name = 'LensRefusal';
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

// Thrown by a production vendor body that has no decision behind it yet (D1, D2, D3). It never returns a pass.
// The wrapper catches it like any vendor failure, so the caller gets 'unavailable' / 'unknown' and a human decides.
export class NeedsLiveWireError extends Error {
  constructor(what: string) {
    super(`NEEDS_LIVE_WIRE: ${what} not wired`);
    this.name = 'NeedsLiveWireError';
  }
}

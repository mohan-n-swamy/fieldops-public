// Pure: great-circle distance in metres between two points given in micro-degrees (the wire's lat_e6 and lng_e6).
// Used only to show the worker where they stand against the post circle before a punch. The server decides inside or outside (C06).
export function distanceM(a: { lat_e6: number; lng_e6: number }, b: { lat_e6: number; lng_e6: number }): number {
  const rad = (e6: number) => (e6 / 1e6) * (Math.PI / 180);
  const dLat = rad(b.lat_e6 - a.lat_e6), dLng = rad(b.lng_e6 - a.lng_e6);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat_e6)) * Math.cos(rad(b.lat_e6)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

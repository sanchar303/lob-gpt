// Browser-visible approximation of a local network identity.
export function normalizeNearbyNetworkAddress(value) {
  const address = String(value || '').trim().toLowerCase().split('%')[0];
  if (!address) return 'unknown';

  const ipv4 = address.split('.');
  if (ipv4.length === 4 && ipv4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    return `ipv4:${ipv4.map(Number).join('.')}`;
  }
  if (!address.includes(':')) return `unparsed:${address}`;

  const parseSide = (side) => {
    if (!side) return [];
    const pieces = side.split(':');
    const groups = [];
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index];
      if (piece.includes('.')) {
        if (index !== pieces.length - 1) return null;
        const parts = piece.split('.');
        if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return null;
        const high = (Number(parts[0]) << 8) | Number(parts[1]);
        const low = (Number(parts[2]) << 8) | Number(parts[3]);
        groups.push(high.toString(16), low.toString(16));
      } else {
        if (!/^[a-f0-9]{1,4}$/.test(piece)) return null;
        groups.push(parseInt(piece, 16).toString(16));
      }
    }
    return groups;
  };

  const halves = address.split('::');
  if (halves.length > 2) return `unparsed:${address}`;
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return `unparsed:${address}`;
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return `unparsed:${address}`;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return `unparsed:${address}`;

  if (groups.slice(0, 5).every((part) => part === '0') && groups[5] === 'ffff') {
    const high = parseInt(groups[6], 16);
    const low = parseInt(groups[7], 16);
    return `ipv4:${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }

  // IPv6 privacy addresses can differ in their lower 64 bits on one LAN.
  return `ipv6-64:${groups.slice(0, 4).join(':')}`;
}

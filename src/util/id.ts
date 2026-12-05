/**
 * Time-ordered, collision-resistant id (UUIDv7-shaped) with no native crypto dependency.
 * Ids are client-generated so offline creates have a stable identity before the server sees them.
 */
export function newId(now: number = Date.now(), rand: () => number = Math.random): string {
  const hex = (n: number, len: number) => n.toString(16).padStart(len, '0').slice(-len);
  const r = (len: number) => {
    let s = '';
    while (s.length < len) {
      s += hex(Math.floor(rand() * 0x100000000), 8);
    }
    return s.slice(0, len);
  };
  const t = hex(now, 12);
  return `${t.slice(0, 8)}-${t.slice(8, 12)}-7${r(3)}-${(8 + Math.floor(rand() * 4)).toString(16)}${r(3)}-${r(12)}`;
}

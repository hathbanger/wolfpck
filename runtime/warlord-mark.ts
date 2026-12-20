// The approved Warlord artwork. Keep this data aligned with brand/wolfpack-warlord.svg.
export const warlordPaths = [
  "M 732,128 L 820,233 Q 877,215 934,233 L 1022,128 L 1041,258 L 1028,286 L 1005,209 L 999,281 Q 1064,337 1083,389 L 1043,369 Q 1069,407 1067,447 L 999,488 L 945,550 L 965,468 L 1033,383 L 945,438 L 922,553 L 877,614 L 832,553 L 809,438 L 721,383 L 789,468 L 809,550 L 755,488 L 687,447 Q 685,407 711,369 L 671,389 Q 690,337 755,281 L 749,209 L 726,286 L 713,258 Z",
  "M 757,319 L 851,378 L 851,435 L 835,386 L 794,375 Q 774,365 757,319 Z",
  "M 997,319 L 903,378 L 903,435 L 919,386 L 960,375 Q 980,365 997,319 Z",
  "M 852,516 Q 877,507 902,516 L 877,566 Z",
] as const

export const warlordPath = warlordPaths.join(' ')
export const warlordScale = 64 / 554
export const warlordTransform = `scale(${warlordScale}) translate(-600 -96)`

// A single even-odd path keeps the eye, cheek and muzzle cutouts transparent.
export function warlordPathElement(fill: string, attributes = '') {
  return `<path${attributes} fill="${fill}" fill-rule="evenodd" d="${warlordPath}" transform="${warlordTransform}"/>`
}

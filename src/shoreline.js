import { CatmullRomCurve3, Vector3 } from 'three';

// Approximate the Kyōkochi shoreline around the existing pavilion (at the origin).
// Coordinates follow the viewer's X/Z plane; +Z is south and +X is east.
const shoreline = [
  [-27, -5], [-9, -9], [7, -10], [23, -4], [36, 7], [46, 24],
  [53, 45], [55, 65], [46, 82], [27, 88], [3, 92], [-22, 87],
  [-46, 73], [-57, 53], [-54, 35], [-44, 18], [-45, 5],
];

export function shorePoints(count) {
  const curve = new CatmullRomCurve3(shoreline.map(([x, z]) => new Vector3(x, 0, z)), true);
  return curve.getSpacedPoints(count).slice(0, -1).map(({ x, z }) => [x, z]);
}

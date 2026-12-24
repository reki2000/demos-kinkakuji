// Japanese with its English counterpart; the stylesheet stacks the two.
export const bi = (ja, en) => `<span lang="ja">${ja}</span><small lang="en">${en}</small>`;

// Reduce "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)" and the like to the product name.
export function cleanName(text) {
  const nested = /ANGLE \((Samsung [^()]+)\)/.exec(text)?.[1]; if (nested) return nested;
  const inner = /^ANGLE \((.*)\)$/.exec(text)?.[1];
  let name = inner ? inner.replace(/^[^,]*, */, '') : text;
  name = name.replace(/^ANGLE \w+ Renderer: */, '').replace(/, (Unspecified Version|Version .*|OpenGL.*|D3D.*|or similar)$/i, '');
  return name.replace(/ *(Direct3D|vs_|OpenGL|\/PCIe|\/SSE).*$/, '').replace(/^Vulkan [\d.]+ \((.*?)( \(.*)?\)?$/, '$1').replace(/\((R|TM|C)\)/gi, '').replace(/ *\((0x[\da-f]+|radeonsi.*)\)/i, '').replace(/,? or similar$/i, '').replace(/\s+/g, ' ').trim();
}

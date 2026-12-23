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

// WebGPU usually reveals only the vendor and architecture, while WebGL names the product.
// Trust that name only if it belongs to the same vendor.
export function gpuName(info) {
  if (info?.description) return cleanName(info.description);
  let product = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl', { powerPreference: 'high-performance' }), extension = gl?.getExtension('WEBGL_debug_renderer_info');
    product = cleanName(String(gl?.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '')); gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* The name is only informative. */ }
  if (/^(WebKit|Mozilla|Generic)/.test(product)) product = '';
  const vendor = info?.vendor ?? '', alias = { amd: /amd|radeon/i, nvidia: /nvidia|geforce|quadro/i, qualcomm: /qualcomm|adreno/i, arm: /mali|arm|immortalis/i, 'img-tec': /powervr|imagination/i };
  if (product && (!vendor || (alias[vendor] ?? new RegExp(vendor, 'i')).test(product))) return product;
  return [vendor, info?.architecture].filter(Boolean).join(' ').toUpperCase();
}

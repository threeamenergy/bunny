// Trims parts of Electron that Bunny never uses, to keep the download small.
// Bunny draws a small 2D canvas with hardware acceleration off, so the GPU shader compilers
// (DirectX/WebGPU) and the software Vulkan renderer (WebGL fallback) are dead weight.
const fs = require('fs');
const path = require('path');

const UNUSED = ['dxcompiler.dll', 'dxil.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'];

exports.default = async function afterPack({ appOutDir }) {
  for (const name of UNUSED) {
    try { fs.unlinkSync(path.join(appOutDir, name)); } catch {}
  }
};

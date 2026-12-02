"use strict";

async function readTiff(file) {
  const tiff = await GeoTIFF.fromBlob(file);
  const image = await tiff.getImage(0);
  const width = image.getWidth();
  const height = image.getHeight();
  checkImageDimensions(width, height);

  const directory = image.getFileDirectory();
  const orientation = await directory.loadValue("Orientation") ?? 1;
  if (orientation !== 1) throw new Error("此 TIFF 使用了旋转或镜像方向，请将图像保存为左上方向后重新导入");
  const photometric = await directory.loadValue("PhotometricInterpretation") ?? (image.getSamplesPerPixel() === 1 ? 1 : 2);
  const gray = photometric === 0 || photometric === 1;
  const bits = image.getBitsPerSample();
  const sampleFormat = image.getSampleFormat();
  const floatGray = gray && bits === 32 && sampleFormat === 3;
  const samples = gray || photometric === 3 ? 1 : image.getSamplesPerPixel();
  for (let index = 0; !floatGray && index < samples; index++) {
    if (![8, 16].includes(bits) || image.getSampleFormat(index) !== 1 || image.getBitsPerSample(index) !== bits) {
      const format = { 1: "无符号整数", 2: "有符号整数", 3: "浮点" }[sampleFormat] ?? `样本格式 ${sampleFormat}`;
      throw new Error(`此 TIFF 为 ${bits} 位${format}${gray ? "灰度" : "彩色"}。支持无符号 8/16 位 TIFF 和 32 位浮点灰度 TIFF`);
    }
  }
  if (!gray && photometric !== 2 && bits === 16) throw new Error("16 位 TIFF 支持灰度和 RGB 图像");

  const source = newCanvas(width, height);
  const ctx = source.getContext("2d", { alpha: false, willReadFrequently: true });
  const preview = ctx.createImageData(width, height);
  const size = width * height;
  let intensities = null;

  if (gray) {
    intensities = await image.readRasters({ samples: [0], interleave: true });
    if (intensities.length !== size) throw new Error("TIFF 灰度数据不完整");
    let min = 0;
    let max = 255;
    if (bits === 16 || floatGray) {
      min = Infinity;
      max = -Infinity;
      for (const value of intensities) {
        if (!Number.isFinite(value)) throw new Error("这张 TIFF 含有 NaN 或无穷大像素，无法生成完整的强度曲线");
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      if (bits === 16 && min === max) {
        min = 0;
        max = 65535;
      }
    }
    const scale = min === max ? 0 : 255 / (max - min);
    for (let i = 0; i < size; i++) {
      const at = i * 4;
      const value = scale === 0 && min !== 0 ? 128 : (intensities[i] - min) * scale;
      const shade = photometric === 0 ? 255 - value : value;
      preview.data[at] = preview.data[at + 1] = preview.data[at + 2] = shade;
      preview.data[at + 3] = 255;
    }
  } else {
    const rgb = photometric === 2
      ? await image.readRasters({ samples: [0, 1, 2], interleave: true })
      : await image.readRGB({ interleave: true });
    if (rgb.length !== size * 3) throw new Error("TIFF 彩色数据不完整");
    const scale = bits === 16 ? 1 / 257 : 1;
    if (bits === 16) intensities = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      const red = rgb[i * 3];
      const green = rgb[i * 3 + 1];
      const blue = rgb[i * 3 + 2];
      const at = i * 4;
      preview.data[at] = red * scale;
      preview.data[at + 1] = green * scale;
      preview.data[at + 2] = blue * scale;
      preview.data[at + 3] = 255;
      if (intensities) intensities[i] = rgbIntensity(red, green, blue);
    }
  }

  ctx.putImageData(preview, 0, 0);
  return {
    source,
    intensities,
    format: `TIFF ${bits} 位${floatGray ? "浮点" : ""}${gray ? "灰度" : "彩色"}`,
    multiplePages: Boolean(directory.nextIFDByteOffset)
  };
}

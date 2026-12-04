"use strict";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), node => [node.id, node]));
const palette = ["#1a68d1", "#a52caf", "#c2353c", "#188048", "#9a540c", "#167c92"];
const images = [];
let active = null;
let drag = null;
let firstPoint = null;
let importing = false;
let exporting = false;
let nextColor = 0;
let previewState = null;
let syncedSelection = null;
let displayCache = null;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const getContext = canvas => canvas.getContext("2d");
const emptySelection = () => ({ roi: null, line: null });
const fullView = () => ({ x: 0, y: 0, scale: 1 });
const maxViewScale = 16;
const roiHandles = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [-1, 0], [1, 0], [0, 1]];
const imageViews = new Map([
  [ui.original, { key: "view", in: ui["zoom-in"], out: ui["zoom-out"], reset: ui["zoom-reset"], pan: ui.pan }],
  [ui.zoom, { key: "detailView", in: ui["detail-in"], out: ui["detail-out"], reset: ui["detail-reset"], pan: ui["detail-pan"] }]
]);
const arrowOffsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function announce(message = "", error = false) {
  ui.notice.textContent = message;
  ui.notice.classList.toggle("error", error);
}

function snapRoi(roi, { width, height }) {
  const x = clamp(Math.round(roi.x * width), 0, width - 1);
  const y = clamp(Math.round(roi.y * height), 0, height - 1);
  const right = clamp(Math.round((roi.x + roi.w) * width), x + 1, width);
  const bottom = clamp(Math.round((roi.y + roi.h) * height), y + 1, height);
  return { x: x / width, y: y / height, w: (right - x) / width, h: (bottom - y) / height };
}

function selectionForSource(selection, source) {
  if (!selection.roi) return selection;
  const roi = snapRoi(selection.roi, source);
  const keepInRoi = point => ({
    x: clamp(point.x, roi.x, roi.x + roi.w),
    y: clamp(point.y, roi.y, roi.y + roi.h)
  });
  const { line } = selection;
  return { roi, line: line ? { a: keepInRoi(line.a), b: keepInRoi(line.b) } : null };
}

function updateSelection(selection, resetDetail = false) {
  const targets = ui.sync.checked ? images : [active];
  if (ui.sync.checked) syncedSelection = selection;
  for (const image of targets) {
    image.selection = selectionForSource(selection, image.source);
    image.profile = image.selection.line ? sample(image) : null;
    if (resetDetail || !selection.roi) image.detailView = fullView();
  }
}

function newCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function addImage(name, decoded, sourceSelection) {
  const { source, intensities = null, format = "", fileName = name, rasterFile = null } = decoded;
  const factor = Math.min(1, 76 / Math.max(source.width, source.height));
  const thumb = newCanvas(Math.max(1, Math.round(source.width * factor)), Math.max(1, Math.round(source.height * factor)));
  getContext(thumb).drawImage(source, 0, 0, thumb.width, thumb.height);
  const template = sourceSelection || (ui.sync.checked && active && syncedSelection) || emptySelection();
  const selection = selectionForSource(template, source);
  const image = {
    name, fileName, source, thumb: thumb.toDataURL(), color: palette[nextColor++ % palette.length], selection,
    intensities, format, rasterFile, profile: null, view: fullView(), detailView: fullView()
  };
  image.profile = selection.line ? sample(image) : null;
  images.push(image);
  return image;
}

function checkImageDimensions(width, height) {
  const loadedPixels = images.reduce((sum, entry) => sum + entry.source.width * entry.source.height, 0);
  if (width < 1 || height < 1 || width * height > 24_000_000 || width > 16384 || height > 16384) {
    throw new Error("图像尺寸超出上限（2400 万像素，单边最多 16384 像素）");
  }
  if (loadedPixels + width * height > 64_000_000) throw new Error("已达总像素上限，请先移除部分图像");
}

async function withBrowserImage(file, useImage) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return useImage(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readImage(file) {
  if (/\.tiff?$/i.test(file.name)) return readTiff(file);
  if (!/\.(png|jpe?g|bmp|webp)$/i.test(file.name)) throw new Error("支持 PNG、JPG、BMP、WebP、TIFF");
  if (/\.png$/i.test(file.name)) {
    const header = new Uint8Array(await file.slice(0, 25).arrayBuffer());
    if (header[0] === 137 && header[24] === 16) throw new Error("当前版本无法保留这张 PNG 的 16 位强度");
  }
  return withBrowserImage(file, image => {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    checkImageDimensions(width, height);
    const source = newCanvas(width, height);
    const ctx = source.getContext("2d", { willReadFrequently: true, alpha: false });
    ctx.drawImage(image, 0, 0);
    return { source, rasterFile: file };
  });
}

async function importFiles(files) {
  if (!files.length || importing) return;
  importing = true;
  renderControls();
  announce("正在读取图像…");
  let first = null;
  let loaded = 0;
  let multipageTiffs = 0;
  const failures = [];
  for (const file of files) {
    try {
      const decoded = await readImage(file);
      const image = addImage(file.name.replace(/\.[^.]+$/, ""), { ...decoded, fileName: file.name });
      first ||= image;
      loaded++;
      if (decoded.multiplePages) multipageTiffs++;
    } catch (error) {
      failures.push(`${file.name}：${error.message || "无法读取图像"}`);
    }
  }
  importing = false;
  if (!active) active = first;
  render();
  const status = loaded ? `已导入 ${loaded} 张图像。` : "";
  const pageNotice = multipageTiffs ? `${multipageTiffs} 份多页 TIFF 已读取首页。` : "";
  announce([status, pageNotice, ...failures].filter(Boolean).join("\n"), failures.length > 0);
}

function demoImage(index) {
  const size = 280;
  const demo = newCanvas(size, size);
  const ctx = getContext(demo);
  const rgba = ctx.createImageData(size, size);
  let seed = 469;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const spots = Array.from({ length: 68 }, () => [random() * size, random() * size, 2 + random() * 3, 24 + random() * 95])
    .filter(([x, y]) => Math.hypot(x - 152, y - 148) > 45);
  spots.push([140, 139, 3.5, 162], [153, 149, 5, 205], [172, 165, 4, 153]);
  const background = [28, 8, 13, 20][index];
  const spread = [1, .68, 1.3, 2.1][index];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = background + random() * [24, 5, 8, 10][index];
      for (const [cx, cy, radius, height] of spots) {
        const dx = x - cx;
        const dy = y - cy;
        if (Math.abs(dx) > 30 || Math.abs(dy) > 30) continue;
        value += height * [1, 1.05, .83, .71][index] * Math.exp(-(dx * dx + dy * dy) / (2 * (radius * spread) ** 2));
      }
      const offset = (y * size + x) * 4;
      rgba.data[offset] = rgba.data[offset + 1] = rgba.data[offset + 2] = value;
      rgba.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(rgba, 0, 0);
  return demo;
}

function loadExample() {
  const selection = {
    roi: { x: .40, y: .39, w: .29, h: .29 },
    line: { a: { x: .42, y: .43 }, b: { x: .66, y: .635 } }
  };
  ["示例 A", "示例 B", "示例 C", "示例 D"].forEach((name, index) => addImage(name, { source: demoImage(index) }, selection));
  active = images[0];
  syncedSelection = active.selection;
  render();
  announce("已打开 4 张模拟图像。可以重画选区和采样线。");
}

function openExample() {
  if (images.length) window.open(new URL("#example", location.href).href, "_blank", "noopener");
  else loadExample();
}

function selectImage(image) {
  active = image;
  displayCache = null;
  firstPoint = null;
  drag = null;
  for (const { pan } of imageViews.values()) pan.setAttribute("aria-pressed", "false");
  render();
}

function removeImage(image) {
  const index = images.indexOf(image);
  images.splice(index, 1);
  if (active === image) selectImage(images[Math.min(index, images.length - 1)] || null);
  else render();
}

function displaySource(image) {
  if (!image.lut) return image.source;
  if (displayCache?.image === image && displayCache.lut === image.lut) return displayCache.canvas;
  const canvas = colorizedImage(image.source, image.lut);
  if (image === active) displayCache = { image, lut: image.lut, canvas };
  return canvas;
}

function pixelPoint(point, { width, height }) {
  return {
    x: clamp(point.x * width - .5, 0, width - 1),
    y: clamp(point.y * height - .5, 0, height - 1)
  };
}

function sample(image) {
  const { source, selection } = image;
  const { width, height } = source;
  const { a, b } = selection.line;
  const { x: startX, y: startY } = pixelPoint(a, source);
  const { x: endX, y: endY } = pixelPoint(b, source);
  const length = Math.hypot(endX - startX, endY - startY);
  if (length < .0001) return null;
  const left = Math.floor(Math.min(startX, endX));
  const top = Math.floor(Math.min(startY, endY));
  const right = Math.ceil(Math.max(startX, endX));
  const bottom = Math.ceil(Math.max(startY, endY));
  const rowWidth = right - left + 1;
  const raw = image.intensities;
  const rgba = raw ? null : getContext(source).getImageData(left, top, rowWidth, bottom - top + 1).data;
  const intensity = (x, y) => {
    if (raw) return raw[y * width + x];
    const at = ((y - top) * rowWidth + x - left) * 4;
    return rgbIntensity(rgba[at], rgba[at + 1], rgba[at + 2]);
  };
  const intervals = Math.ceil(length);
  const points = [];
  let minimum = 0;
  let peak = 0;
  for (let index = 0; index <= intervals; index++) {
    const t = index / intervals;
    const x = clamp(startX + (endX - startX) * t, left, right);
    const y = clamp(startY + (endY - startY) * t, top, bottom);
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, right);
    const y1 = Math.min(y0 + 1, bottom);
    const fx = x - x0;
    const fy = y - y0;
    const upper = intensity(x0, y0) * (1 - fx) + intensity(x1, y0) * fx;
    const lower = intensity(x0, y1) * (1 - fx) + intensity(x1, y1) * fx;
    const value = upper * (1 - fy) + lower * fy;
    points.push({ distance: t * length, x, y, value });
    minimum = Math.min(minimum, value);
    peak = Math.max(peak, value);
  }
  return { points, length, minimum, peak };
}

const rgbIntensity = (red, green, blue) => .2126 * red + .7152 * green + .0722 * blue;

function roiLabels(image, roi = image.selection.roi) {
  const { width, height } = image.source;
  return [
    `x=${Math.round(roi.x * width)}`,
    `y=${Math.round(roi.y * height)}`,
    `w=${Math.round(roi.w * width)}`,
    `h=${Math.round(roi.h * height)}`
  ];
}

function niceAxis(maximum) {
  if (maximum <= 0) return 1;
  const unit = 10 ** Math.floor(Math.log10(maximum / 4));
  const steps = [1, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10];
  const step = steps.find(value => value * unit * 4 >= maximum) ?? 10;
  return step * unit * 4;
}

function profileBounds(image, showFit, sharedRange) {
  const comparable = sharedRange ? images : [image];
  let minimum = 0;
  let peak = 0;
  for (const { profile } of comparable) {
    if (!profile) continue;
    const fit = showFit ? fwhmFit(profile) : null;
    minimum = Math.min(minimum, profile.minimum, fit?.baseline ?? 0);
    peak = Math.max(peak, profile.peak, fit ? fit.baseline + fit.amplitude : 0);
  }
  const yMin = minimum < 0 ? -niceAxis(-minimum) : 0;
  const yMax = peak > 0 || yMin === 0 ? niceAxis(peak) : 0;
  return { yMin, yMax, xMax: niceAxis(image.profile.length) };
}

function fitCanvas(canvas, aspect) {
  const stage = canvas.parentElement;
  const maxWidth = stage.clientWidth - 16;
  const maxHeight = stage.clientHeight - 16;
  if (maxWidth < 1 || maxHeight < 1) return null;
  const width = Math.max(1, Math.min(maxWidth, maxHeight * aspect));
  const height = Math.max(1, Math.min(maxHeight, width / aspect));
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  const scale = Math.min(2, devicePixelRatio || 1);
  const bufferWidth = Math.max(1, Math.round(width * scale));
  const bufferHeight = Math.max(1, Math.round(height * scale));
  if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
  if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
  return [width, height];
}

function asLocal(point, roi) {
  return { x: (point.x - roi.x) / roi.w, y: (point.y - roi.y) / roi.h };
}

function inRoi(point) {
  const roi = active.selection.roi;
  return { x: roi.x + point.x * roi.w, y: roi.y + point.y * roi.h };
}

function paintMarker(ctx, a, b, width, height, color, handles = false) {
  const ax = a.x * width;
  const ay = a.y * height;
  ctx.strokeStyle = "#151e28";
  if (b) {
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(b.x * width, b.y * height);
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(ax, ay, 3.5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
  if (b && handles) {
    const rect = [b.x * width - 3, b.y * height - 3, 6, 6];
    ctx.fillRect(...rect);
    ctx.strokeRect(...rect);
  }
}

function calibratedPixelSize() {
  const input = ui["pixel-size"];
  if (input.validity.badInput) return NaN;
  if (!input.value) return null;
  const size = input.valueAsNumber;
  return Number.isFinite(size) && size > 0 ? size : NaN;
}

function imageScaleBar(image, visiblePixels) {
  if (image !== images[0] || !ui["scale-bar"].checked) return null;
  return scaleBar(visiblePixels, calibratedPixelSize());
}

function paintScaleBar(ctx, bar, width, height) {
  if (!bar || width < 35 || height < 25) return;
  const right = width - 10;
  const left = right - bar.fraction * width;
  const y = height - 10;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.strokeStyle = "#172432";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.font = "bold 12px Microsoft YaHei UI, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#172432";
  ctx.strokeText(bar.label, right, y - 5, width - 20);
  ctx.fillStyle = "#fff";
  ctx.fillText(bar.label, right, y - 5, width - 20);
  ctx.restore();
}

function paintStage(canvas, zoom, selection = active.selection) {
  const { source, color } = active;
  const view = canvasView(canvas);
  const roi = selection.roi;
  const area = zoom ? {
    x: roi.x + view.x * roi.w,
    y: roi.y + view.y * roi.h,
    w: view.w * roi.w,
    h: view.h * roi.h
  } : view;
  const dims = fitCanvas(canvas, area.w * source.width / (area.h * source.height));
  if (!dims) return;
  const [width, height] = dims;
  const ctx = getContext(canvas);
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = !zoom && active.view.scale === 1;
  ctx.drawImage(displaySource(active), area.x * source.width, area.y * source.height, area.w * source.width, area.h * source.height, 0, 0, width, height);
  if (!zoom && selection.roi) {
    const roi = selection.roi;
    const origin = asLocal(roi, area);
    const rect = [origin.x * width, origin.y * height, roi.w / area.w * width, roi.h / area.h * height];
    ctx.strokeStyle = "#111920";
    ctx.lineWidth = 4;
    ctx.strokeRect(...rect);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.strokeRect(...rect);
    ctx.fillStyle = "#fff";
    ctx.lineWidth = 1;
    for (const handle of roiHandles) {
      const point = asLocal(handlePoint(roi, handle), area);
      const box = [point.x * width - 3, point.y * height - 3, 6, 6];
      ctx.fillRect(...box);
      ctx.strokeRect(...box);
    }
  }
  if (zoom && firstPoint && drag?.mode !== "line") {
    paintMarker(ctx, asLocal(inRoi(firstPoint), area), null, width, height, color);
  } else if (selection.line) {
    const { a, b } = selection.line;
    paintMarker(ctx, asLocal(a, area), asLocal(b, area), width, height, color, zoom);
  }
  if (!zoom) paintScaleBar(ctx, imageScaleBar(active, area.w * source.width), width, height);
}

function lineInfo(line, roi) {
  if (firstPoint && !drag?.moved) {
    const { x, y } = pixelPoint(inRoi(firstPoint), active.source);
    return `起点 (${x.toFixed(2)}, ${y.toFixed(2)}) px · 请单击终点`;
  }
  if (!line) return roi ? "等待绘制采样线" : "";
  const a = pixelPoint(line.a, active.source);
  const b = pixelPoint(line.b, active.source);
  const coordinate = ({ x, y }) => `(${x.toFixed(2)}, ${y.toFixed(2)})`;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const count = !drag?.moved && active.profile ? ` · ${active.profile.points.length} 个采样点` : "";
  return `起点 ${coordinate(a)} → 终点 ${coordinate(b)} px · 长度 ${length.toFixed(2)} px${count}`;
}

function drawStages() {
  if (!active) return;
  let selection = active.selection;
  if (drag?.moved && drag.mode !== "pan") {
    if (drag.canvas === ui.original) selection = draggedSelection(drag, drag.end, drag.shift);
    else selection = { ...selection, line: draggedLine(drag, drag.end, drag.shift) };
  }
  const roi = selection.roi;
  ui.zoom.hidden = !roi;
  ui["zoom-empty"].hidden = Boolean(roi);
  ui["roi-info"].textContent = roi ? roiLabels(active, roi).join(", ") + " px" : "拖动鼠标绘制矩形选区";
  ui["zoom-coordinates"].textContent = roi ? roiLabels(active, roi).join(", ") : "";
  ui["line-info"].textContent = lineInfo(selection.line, roi);
  paintStage(ui.original, false, selection);
  if (roi) paintStage(ui.zoom, true, selection);
}

const tick = value => Number(value.toPrecision(4)).toString();

function drawChart(canvas, image, { showFit, sharedRange, pixelSize }) {
  const width = 360;
  const height = showFit ? 189 : 168;
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = getContext(canvas);
  ctx.scale(2, 2);
  const { xMax, yMin, yMax } = profileBounds(image, showFit, sharedRange);
  const left = 44;
  const top = showFit ? 50 : 32;
  const plotW = width - 62;
  const plotH = 94;
  const bottom = top + plotH;
  ctx.font = "11px Microsoft YaHei UI, sans-serif";
  ctx.fillStyle = "#526573";
  ctx.fillText("强度", 3, 15);
  const fit = showFit ? fwhmFit(image.profile) : null;
  const fitColor = "#9d4525";
  if (showFit) {
    ctx.fillStyle = image.color;
    ctx.fillText("● 采样点", left, 15);
    if (fit) {
      ctx.fillStyle = fitColor;
      ctx.fillText("━ 高斯拟合", left + 65, 15);
    }
    ctx.fillStyle = "#526573";
    const physical = pixelSize * (fit?.fwhm ?? 0);
    const calibrated = physical > 0 && Number.isFinite(physical) ? `（${tick(physical)} µm）` : "";
    const summary = fit
      ? `FWHM ${tick(fit.fwhm)} px${calibrated}  ·  R² ${fit.rSquared.toFixed(3)}`
      : "FWHM 未计算 · 未获得完整且可靠的单峰拟合";
    ctx.fillText(summary, left, 33);
  }
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const y = bottom - plotH * i / 4;
    ctx.strokeStyle = i === 0 ? "#a1b1ba" : "#e5ebed";
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + plotW, y);
    ctx.stroke();
    ctx.fillText(tick(yMin + (yMax - yMin) * i / 4), left - 6, y + 4);
  }
  ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) ctx.fillText(tick(xMax * i / 4), left + plotW * i / 4, bottom + 16);
  ctx.fillText("距离（px）", left + plotW / 2, height - 5);
  const xPosition = distance => left + distance / xMax * plotW;
  const yPosition = value => bottom - (value - yMin) / (yMax - yMin) * plotH;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 2, top - 2, plotW + 4, plotH + 4);
  ctx.clip();
  if (showFit) {
    ctx.fillStyle = image.color;
    ctx.beginPath();
    for (const { distance, value } of image.profile.points) {
      const x = xPosition(distance);
      const y = yPosition(value);
      ctx.moveTo(x + 1.45, y);
      ctx.arc(x, y, 1.45, 0, 2 * Math.PI);
    }
    ctx.fill();
    if (fit) {
      ctx.strokeStyle = fitColor;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(left, yPosition(gaussianValue(fit, 0)));
      for (let index = 1; index <= plotW * 2; index++) {
        const distance = image.profile.length * index / (plotW * 2);
        ctx.lineTo(xPosition(distance), yPosition(gaussianValue(fit, distance)));
      }
      ctx.stroke();
      const half = yPosition(fit.baseline + fit.amplitude / 2);
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xPosition(fit.center - fit.fwhm / 2), half);
      ctx.lineTo(xPosition(fit.center + fit.fwhm / 2), half);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  ctx.strokeStyle = image.color;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  image.profile.points.forEach(({ distance, value }, index) => {
    const x = xPosition(distance);
    const y = yPosition(value);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

function renderImages() {
  const rows = images.map(image => {
    const row = document.createElement("li");
    row.className = "image-row";
    const item = document.createElement("button");
    item.className = "image-item";
    item.setAttribute("aria-pressed", String(image === active));
    item.title = image.name;
    const img = document.createElement("img");
    img.src = image.thumb;
    img.alt = "";
    const text = document.createElement("span");
    text.textContent = image.name;
    const dims = document.createElement("small");
    dims.textContent = `${image.source.width} × ${image.source.height} px`;
    text.append(dims);
    item.append(img, text);
    item.addEventListener("click", () => selectImage(image));
    const remove = document.createElement("button");
    remove.className = "remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `移除 ${image.name}`);
    remove.addEventListener("click", () => removeImage(image));
    row.append(item, remove);
    return row;
  });
  ui.images.replaceChildren(...rows);
}

function renderResults() {
  const cards = images.map(image => {
    const card = document.createElement("article");
    card.className = "result";
    card.style.setProperty("--series", image.color);
    const title = document.createElement("h3");
    title.textContent = image.name;
    card.append(title);
    if (image.profile) {
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-label", `${image.name} 的强度曲线`);
      drawChart(canvas, image, {
        showFit: ui["fit-fwhm"].checked,
        sharedRange: ui.common.checked,
        pixelSize: image === images[0] ? calibratedPixelSize() : null
      });
      card.append(canvas);
    } else {
      const pending = document.createElement("p");
      pending.textContent = "请绘制一条采样线。";
      card.append(pending);
    }
    return card;
  });
  ui.results.replaceChildren(...cards);
}

function renderControls() {
  const sampled = images.filter(image => image.profile);
  const hasProfile = sampled.length > 0;
  const hasStyle = ui["export-panels"].checked || ui["export-comparison"].checked;
  ui.export.disabled = !hasProfile || !hasStyle || importing || exporting;
  ui.preview.disabled = ui.export.disabled;
  ui["export-image"].disabled = !active || importing || ui["download-image"].disabled;
  ui.csv.disabled = !hasProfile;
  ui.files.disabled = importing;
  ui["image-lut"].disabled = !active;
  ui["image-lut"].value = active?.lut ?? "";
  ui.count.textContent = `${images.length} 张`;
  const reference = ui["export-comparison"].checked ? comparisonReference(sampled) : null;
  ui["distance-reference"].hidden = !reference;
  ui["distance-reference"].textContent = reference ? `距离以 ${reference.fileName} 的像素为准。` : "";
}

function canvasView(canvas) {
  const { x, y, scale } = active[imageViews.get(canvas).key];
  return { x, y, w: 1 / scale, h: 1 / scale };
}

function renderViewControls(canvas) {
  const controls = imageViews.get(canvas);
  const { scale } = active[controls.key];
  const available = canvas === ui.original || Boolean(active.selection.roi);
  controls.out.disabled = !available || scale === 1;
  controls.reset.disabled = controls.out.disabled;
  controls.reset.textContent = `${Math.round(scale * 100)}%`;
  controls.in.disabled = !available || scale === maxViewScale;
  controls.pan.disabled = controls.out.disabled;
  if (controls.pan.disabled) controls.pan.setAttribute("aria-pressed", "false");
  canvas.dataset.pan = controls.pan.getAttribute("aria-pressed");
}

function setView(canvas, scale, x, y) {
  const maxOffset = 1 - 1 / scale;
  active[imageViews.get(canvas).key] = { scale, x: clamp(x, 0, maxOffset), y: clamp(y, 0, maxOffset) };
  renderViewControls(canvas);
  paintStage(canvas, canvas === ui.zoom);
}

function scaleView(canvas, factor, anchor = { x: .5, y: .5 }) {
  if (!active || drag || (canvas === ui.zoom && !active.selection.roi)) return false;
  const view = active[imageViews.get(canvas).key];
  const scale = clamp(view.scale * factor, 1, maxViewScale);
  if (scale === view.scale) return false;
  const shift = 1 / view.scale - 1 / scale;
  setView(canvas, scale, view.x + anchor.x * shift, view.y + anchor.y * shift);
  return true;
}

function render() {
  ui.empty.hidden = Boolean(active);
  ui.editor.hidden = !active;
  renderControls();
  renderImages();
  if (!active) return;
  const { width, height } = active.source;
  const { roi } = active.selection;
  ui["active-name"].textContent = active.name;
  ui["active-size"].textContent = `${width} × ${height} px` + (active.format ? ` · ${active.format}` : "");
  ui.reset.disabled = !roi;
  for (const canvas of imageViews.keys()) renderViewControls(canvas);
  drawStages();
  renderResults();
}

function pointerInCanvas(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1)
  };
}

function normalizedPointer(event, canvas) {
  const point = pointerInCanvas(event, canvas);
  const view = canvasView(canvas);
  return { x: view.x + point.x * view.w, y: view.y + point.y * view.h };
}

function selectionRect(a, b, square) {
  const { width, height } = active.source;
  const ax = Math.round(a.x * width);
  const ay = Math.round(a.y * height);
  const bx = Math.round(b.x * width);
  const by = Math.round(b.y * height);
  const dx = bx - ax;
  const dy = by - ay;
  if (square) {
    const right = dx === 0 ? ax <= width / 2 : dx > 0;
    const down = dy === 0 ? ay <= height / 2 : dy > 0;
    const requested = Math.max(2, Math.abs(dx), Math.abs(dy));
    const side = Math.min(requested, right ? width - ax : ax, down ? height - ay : ay);
    return { x: (right ? ax : ax - side) / width, y: (down ? ay : ay - side) / height, w: side / width, h: side / height };
  }
  const w = Math.min(width, Math.max(2, Math.abs(dx)));
  const h = Math.min(height, Math.max(2, Math.abs(dy)));
  return { x: Math.min(ax, bx, width - w) / width, y: Math.min(ay, by, height - h) / height, w: w / width, h: h / height };
}

function handlePoint(roi, [horizontal, vertical]) {
  return {
    x: roi.x + (horizontal + 1) * roi.w / 2,
    y: roi.y + (vertical + 1) * roi.h / 2
  };
}

function hitHandle(roi, point) {
  if (!roi) return null;
  const rect = ui.original.getBoundingClientRect();
  const scale = active.view.scale;
  return roiHandles.find(handle => {
    const center = handlePoint(roi, handle);
    return Math.abs(center.x - point.x) * scale * rect.width <= 7
      && Math.abs(center.y - point.y) * scale * rect.height <= 7;
  }) ?? null;
}

function insideRoi(roi, point) {
  return roi && point.x >= roi.x && point.x <= roi.x + roi.w && point.y >= roi.y && point.y <= roi.y + roi.h;
}

function resizeRoi(roi, handle, dx, dy, square) {
  const [horizontal, vertical] = handle;
  const minW = Math.min(roi.w, 2 / active.source.width);
  const minH = Math.min(roi.h, 2 / active.source.height);
  const right = roi.x + roi.w;
  const bottom = roi.y + roi.h;
  const x1 = horizontal < 0 ? clamp(roi.x + dx, 0, right - minW) : roi.x;
  const x2 = horizontal > 0 ? clamp(right + dx, roi.x + minW, 1) : right;
  const y1 = vertical < 0 ? clamp(roi.y + dy, 0, bottom - minH) : roi.y;
  const y2 = vertical > 0 ? clamp(bottom + dy, roi.y + minH, 1) : bottom;
  if (square && horizontal && vertical) {
    return selectionRect(handlePoint(roi, [-horizontal, -vertical]),
      { x: horizontal < 0 ? x1 : x2, y: vertical < 0 ? y1 : y2 }, true);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function draggedSelection(gesture, end, square) {
  if (gesture.mode === "draw") return { roi: selectionRect(gesture.start, end, square), line: null };
  const { roi: previous, line } = active.selection;
  const dx = end.x - gesture.start.x;
  const dy = end.y - gesture.start.y;
  const { width, height } = active.source;
  const roi = gesture.mode === "resize"
    ? snapRoi(resizeRoi(previous, gesture.handle, dx, dy, square), active.source)
    : {
      ...previous,
      x: Math.round(clamp(previous.x + dx, 0, 1 - previous.w) * width) / width,
      y: Math.round(clamp(previous.y + dy, 0, 1 - previous.h) * height) / height
    };
  const remap = point => {
    const local = asLocal(point, previous);
    return { x: roi.x + local.x * roi.w, y: roi.y + local.y * roi.h };
  };
  return { roi, line: line ? { a: remap(line.a), b: remap(line.b) } : null };
}

function selectionCursor(mode, handle) {
  if (mode === "move") return "move";
  if (!handle) return "";
  const [horizontal, vertical] = handle;
  if (!horizontal) return "ns-resize";
  if (!vertical) return "ew-resize";
  return horizontal === vertical ? "nwse-resize" : "nesw-resize";
}

function hitLine(point) {
  const { roi, line } = active.selection;
  if (!line || firstPoint) return null;
  const rect = ui.zoom.getBoundingClientRect();
  const width = rect.width * active.detailView.scale;
  const height = rect.height * active.detailView.scale;
  const a = asLocal(line.a, roi);
  const b = asLocal(line.b, roi);
  const vx = (b.x - a.x) * width;
  const vy = (b.y - a.y) * height;
  const px = (point.x - a.x) * width;
  const py = (point.y - a.y) * height;
  const toA = Math.hypot(px, py);
  const toB = Math.hypot(px - vx, py - vy);
  if (Math.min(toA, toB) <= 7) return toA <= toB ? "a" : "b";
  const projection = (px * vx + py * vy) / (vx * vx + vy * vy);
  if (projection >= 0 && projection <= 1 && Math.hypot(px - projection * vx, py - projection * vy) <= 6) return "body";
  return null;
}

function lineCursor(target) {
  return target === "body" ? "move" : (target ? "grab" : "");
}

function lockLine(anchor, end) {
  const { width, height } = active.source;
  const dx = (end.x - anchor.x) * width;
  const dy = (end.y - anchor.y) * height;
  return Math.abs(dx) >= Math.abs(dy) ? { x: end.x, y: anchor.y } : { x: anchor.x, y: end.y };
}

function draggedLine(gesture, end, shift) {
  if (!gesture.lineTarget) {
    const a = inRoi(gesture.start);
    const b = inRoi(end);
    return { a, b: shift ? lockLine(a, b) : b };
  }
  const { roi, line } = active.selection;
  const a = asLocal(line.a, roi);
  const b = asLocal(line.b, roi);
  const dx = end.x - gesture.start.x;
  const dy = end.y - gesture.start.y;
  if (gesture.lineTarget === "body") {
    const x = clamp(dx, -Math.min(a.x, b.x), 1 - Math.max(a.x, b.x));
    const y = clamp(dy, -Math.min(a.y, b.y), 1 - Math.max(a.y, b.y));
    return { a: inRoi({ x: a.x + x, y: a.y + y }), b: inRoi({ x: b.x + x, y: b.y + y }) };
  }
  const point = gesture.lineTarget === "a" ? a : b;
  const anchor = gesture.lineTarget === "a" ? line.b : line.a;
  const moved = inRoi({ x: clamp(point.x + dx, 0, 1), y: clamp(point.y + dy, 0, 1) });
  return {
    ...line,
    [gesture.lineTarget]: shift ? lockLine(anchor, moved) : moved
  };
}

function finishPointer(event) {
  const current = drag;
  if (!current || current.id !== event.pointerId) return;
  drag = null;
  if (current.mode === "pan") return;
  const end = normalizedPointer(event, current.canvas);
  const moved = current.moved || Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) > 4;
  if (current.canvas === ui.original) {
    ui.original.style.cursor = "";
    if (moved) {
      firstPoint = null;
      updateSelection(draggedSelection(current, end, event.shiftKey), current.mode === "draw");
    } else if (current.mode === "draw" && active.selection.roi) {
      firstPoint = null;
      updateSelection(emptySelection());
    } else {
      return;
    }
  } else {
    ui.zoom.style.cursor = "";
    let line;
    if (current.lineTarget) {
      if (!moved) return;
      line = draggedLine(current, end, event.shiftKey);
    } else {
      const start = moved ? current.start : firstPoint;
      if (!start) {
        firstPoint = end;
        drawStages();
        return;
      }
      line = draggedLine({ start }, end, event.shiftKey);
    }
    const a = pixelPoint(line.a, active.source);
    const b = pixelPoint(line.b, active.source);
    if (Math.hypot(a.x - b.x, a.y - b.y) < .05) {
      announce("请将起点和终点设在不同位置。", true);
      drawStages();
      return;
    }
    firstPoint = null;
    const roi = ui.sync.checked && syncedSelection ? syncedSelection.roi : active.selection.roi;
    updateSelection({ roi, line });
  }
  announce();
  render();
}

for (const canvas of [ui.original, ui.zoom]) {
  const controls = imageViews.get(canvas);
  canvas.addEventListener("pointerdown", event => {
    if (!active || drag || (canvas === ui.zoom && !active.selection.roi)) return;
    const roi = active.selection.roi;
    const original = canvas === ui.original;
    const forceMove = original && roi && event.button === 0 && event.ctrlKey;
    const startView = active[controls.key];
    const panning = !forceMove && startView.scale > 1
      && (event.button === 1 || (event.button === 0 && controls.pan.getAttribute("aria-pressed") === "true"));
    if (event.button !== 0 && !panning) return;
    if (panning || forceMove) event.preventDefault();
    const start = normalizedPointer(event, canvas);
    const handle = original && !panning && !forceMove ? hitHandle(roi, start) : null;
    const lineTarget = original || panning ? null : hitLine(start);
    let mode = panning ? "pan" : "line";
    if (original) {
      canvas.focus({ preventScroll: true });
      if (panning) mode = "pan";
      else if (handle) mode = "resize";
      else if (forceMove || (!event.shiftKey && insideRoi(roi, start))) mode = "move";
      else mode = "draw";
      canvas.style.cursor = selectionCursor(mode, handle);
    } else {
      canvas.style.cursor = lineCursor(lineTarget);
    }
    drag = {
      canvas, start, end: start, clientX: event.clientX, clientY: event.clientY,
      id: event.pointerId, moved: false, shift: event.shiftKey, mode, handle, lineTarget, startView
    };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!drag && active && canvas === ui.original) {
      const roi = active.selection.roi;
      const point = normalizedPointer(event, canvas);
      const canSelect = ui.pan.getAttribute("aria-pressed") !== "true";
      const handle = canSelect && !event.ctrlKey ? hitHandle(roi, point) : null;
      const moving = roi && (event.ctrlKey || (canSelect && !event.shiftKey && insideRoi(roi, point)));
      canvas.style.cursor = selectionCursor(handle ? "resize" : (moving ? "move" : "draw"), handle);
    } else if (!drag && active && canvas === ui.zoom) {
      const canEdit = controls.pan.getAttribute("aria-pressed") !== "true";
      canvas.style.cursor = canEdit ? lineCursor(hitLine(normalizedPointer(event, canvas))) : "";
    }
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.mode === "pan") {
      const rect = canvas.getBoundingClientRect();
      const { x, y, scale } = drag.startView;
      setView(canvas, scale, x - (event.clientX - drag.clientX) / (rect.width * scale),
        y - (event.clientY - drag.clientY) / (rect.height * scale));
      return;
    }
    drag.end = normalizedPointer(event, canvas);
    drag.moved ||= Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) > 4;
    drag.shift = event.shiftKey;
    drawStages();
  });
  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("lostpointercapture", event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    canvas.style.cursor = "";
    drawStages();
  });
  controls.in.addEventListener("click", () => scaleView(canvas, 1.5));
  controls.out.addEventListener("click", () => scaleView(canvas, 1 / 1.5));
  controls.reset.addEventListener("click", () => setView(canvas, 1, 0, 0));
  controls.pan.addEventListener("click", () => {
    controls.pan.setAttribute("aria-pressed", String(controls.pan.getAttribute("aria-pressed") !== "true"));
    canvas.style.cursor = "";
    renderViewControls(canvas);
  });
  canvas.addEventListener("wheel", event => {
    const factor = event.deltaY < 0 ? 1.25 : 1 / 1.25;
    if (event.deltaY && scaleView(canvas, factor, pointerInCanvas(event, canvas))) event.preventDefault();
  }, { passive: false });
}

function updateShiftPreview(event) {
  if (event.key !== "Shift" || !drag || drag.mode === "pan" || drag.shift === event.shiftKey) return;
  drag.shift = event.shiftKey;
  drawStages();
}

window.addEventListener("keydown", updateShiftPreview);
window.addEventListener("keyup", updateShiftPreview);
window.addEventListener("keydown", event => {
  const offset = arrowOffsets[event.key];
  if (!offset || !active?.selection.roi || drag || event.defaultPrevented || ui["preview-dialog"].open
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (![ui.original, document.body, document.documentElement].includes(event.target)) return;
  event.preventDefault();
  const [dx, dy] = offset;
  const { width, height } = active.source;
  const selection = draggedSelection({ mode: "move", start: { x: 0, y: 0 } }, { x: dx / width, y: dy / height });
  if (selection.roi.x === active.selection.roi.x && selection.roi.y === active.selection.roi.y) return;
  firstPoint = null;
  updateSelection(selection);
  render();
});

function saveCsv() {
  const rows = ["图像,距离_px,X_px,Y_px,强度"];
  for (const image of images) {
    if (!image.profile) continue;
    const name = /^[\s\u0000-\u001f]*[=+\-@]|^[\t\r\n]/.test(image.name) ? "'" + image.name : image.name;
    const escaped = '"' + name.replaceAll('"', '""') + '"';
    for (const { distance, x, y, value } of image.profile.points) {
      rows.push([escaped, distance.toFixed(6), x.toFixed(6), y.toFixed(6), value].join(","));
    }
  }
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "线强度数据.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

ui.files.addEventListener("change", () => {
  const files = [...ui.files.files];
  ui.files.value = "";
  void importFiles(files);
});
ui["choose-empty"].addEventListener("click", () => ui.files.click());
ui.drop.addEventListener("dragover", event => {
  event.preventDefault();
  ui.drop.classList.add("dragging");
});
ui.drop.addEventListener("dragleave", event => {
  if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove("dragging");
});
ui.drop.addEventListener("drop", event => {
  event.preventDefault();
  ui.drop.classList.remove("dragging");
  void importFiles([...event.dataTransfer.files]);
});
ui.example.addEventListener("click", openExample);
ui.reset.addEventListener("click", () => {
  drag = null;
  firstPoint = null;
  updateSelection(emptySelection());
  announce();
  render();
});
ui.sync.addEventListener("change", () => {
  if (active && ui.sync.checked) {
    firstPoint = null;
    updateSelection(active.selection);
    render();
  } else {
    renderControls();
  }
});
ui.common.addEventListener("change", renderResults);
ui["fit-fwhm"].addEventListener("change", renderResults);
ui["scale-bar"].addEventListener("change", drawStages);
ui["pixel-size"].addEventListener("input", () => {
  ui["calibration-error"].hidden = !Number.isNaN(calibratedPixelSize());
  if (active) {
    drawStages();
    if (ui["fit-fwhm"].checked) renderResults();
  }
});
ui["image-lut"].addEventListener("change", () => {
  if (!active) return;
  active.lut = ui["image-lut"].value;
  displayCache = null;
  drawStages();
});
ui.csv.addEventListener("click", saveCsv);
function renderPptSettings() {
  const comparison = ui["export-comparison"].checked;
  ui["comparison-fwhm-setting"].hidden = !comparison;
  ui["export-style-required"].hidden = ui["export-panels"].checked || comparison;
  renderControls();
}

ui["export-panels"].addEventListener("change", renderPptSettings);
ui["export-comparison"].addEventListener("change", renderPptSettings);

function pptOptions() {
  const panels = ui["export-panels"].checked;
  const comparison = ui["export-comparison"].checked;
  if (!panels && !comparison) return null;
  const style = comparison ? (panels ? "both" : "comparison") : "panels";
  const input = ui["pixel-size"];
  const pixelSize = calibratedPixelSize();
  if ((comparison || (panels && (ui["scale-bar"].checked || ui["fit-fwhm"].checked))) && Number.isNaN(pixelSize)) {
    announce("像素尺寸请填入大于 0 的数值，也可以留空使用像素距离。", true);
    input.focus();
    return null;
  }
  return { style, pixelSize, comparisonFwhm: comparison && ui["comparison-fwhm"].checked };
}

function pptItems({ style, pixelSize }) {
  const shown = new Set();
  const sampled = images.filter(image => image.profile);
  const reference = comparisonReference(sampled);
  return sampled.map(image => {
    let presentation;
    if (style !== "comparison") {
      const fitChart = ui["fit-fwhm"].checked ? newCanvas(1, 1) : null;
      if (fitChart) drawChart(fitChart, image, {
        showFit: true,
        sharedRange: false,
        pixelSize: image === images[0] ? pixelSize : null
      });
      presentation = {
        display: displaySource(image), fitChart, bar: imageScaleBar(image, image.source.width)
      };
    }
    const coordinates = roiLabels(image);
    const length = image.profile.length.toFixed(2);
    const key = [...coordinates, length].join(",");
    const annotation = shown.has(key) ? null : { coordinates, length, heading: shown.size === 0 };
    shown.add(key);
    return { ...image, presentation, annotation, comparisonLength: reference?.profile.length, distanceReference: reference?.fileName };
  });
}

function comparisonReference(sampled) {
  if (!ui.sync.checked || sampled.length < 2) return null;
  const [first] = sampled;
  const { width, height } = first.source;
  return sampled.some(image => image.source.width !== width || image.source.height !== height) ? first : null;
}

function showPreviewPage() {
  const { items, options, page, pageCount, imagePages } = previewState;
  renderPptPreview(ui["preview-slide"], items, options, page, imagePages);
  ui["preview-fwhm-setting"].hidden = page < imagePages;
  ui["preview-fwhm"].checked = options.comparisonFwhm;
  ui["preview-page"].textContent = `${page + 1} / ${pageCount}`;
  const previous = ui["preview-previous"];
  const next = ui["preview-next"];
  const focused = document.activeElement;
  previous.disabled = page === 0;
  next.disabled = page === pageCount - 1;
  if (focused === previous && previous.disabled) next.focus();
  if (focused === next && next.disabled) previous.focus();
}

function changePreviewPage(offset) {
  if (!previewState) return;
  const page = previewState.page + offset;
  if (page < 0 || page >= previewState.pageCount) return;
  previewState.page = page;
  try {
    showPreviewPage();
  } catch (error) {
    ui["preview-dialog"].close();
    announce(`预览失败：${error.message}`, true);
  }
}

ui.preview.addEventListener("click", () => {
  const options = pptOptions();
  if (!options) return;
  try {
    const items = pptItems(options);
    const imagePages = options.style === "comparison" ? 0 : Math.ceil(items.length / imagesPerPptSlide);
    const pageCount = imagePages + (options.style === "panels" ? 0 : 1);
    previewState = { items, options, page: 0, pageCount, imagePages };
    showPreviewPage();
    ui["preview-dialog"].showModal();
    announce();
  } catch (error) {
    previewState = null;
    announce(`预览失败：${error.message}`, true);
  }
});
ui["export-image"].addEventListener("click", () => {
  if (!active) return;
  const { width, height } = active.source;
  ui["image-export-source"].textContent = `${active.fileName} · ${width} × ${height} px`;
  ui["image-export-depth"].hidden = !/^TIFF (16|32) 位/.test(active.format);
  ui["image-export-status"].textContent = "";
  ui["image-export-status"].classList.remove("error");
  ui["image-export-dialog"].showModal();
});

async function imageExportCanvas(image, format) {
  if (!image.rasterFile) return image.source;
  const { width, height } = image.source;
  return withBrowserImage(image.rasterFile, original => {
    const canvas = newCanvas(width, height);
    const ctx = getContext(canvas);
    if (format === "jpeg") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(original, 0, 0);
    return canvas;
  });
}

ui["image-export-form"].addEventListener("submit", async event => {
  event.preventDefault();
  const image = active;
  const dialog = ui["image-export-dialog"];
  const button = ui["download-image"];
  if (!image || !dialog.open || button.disabled) return;
  const format = ui["image-export-format"].value;
  const status = ui["image-export-status"];
  const fileName = `${image.name || "图像"}.${format === "jpeg" ? "jpg" : format}`;
  const mime = `image/${format}`;
  button.disabled = true;
  renderControls();
  status.classList.remove("error");
  status.textContent = "正在转换图片…";
  try {
    const canvas = await imageExportCanvas(image, format);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, .95));
    if (!dialog.open) return;
    if (!blob || blob.type !== mime) throw new Error("浏览器无法生成所选图片格式。");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = `已生成 ${fileName}`;
  } catch (error) {
    status.classList.add("error");
    status.textContent = `图片导出失败：${error.message}`;
  } finally {
    button.disabled = false;
    renderControls();
  }
});
ui["preview-previous"].addEventListener("click", () => changePreviewPage(-1));
ui["preview-next"].addEventListener("click", () => changePreviewPage(1));
ui["preview-fwhm"].addEventListener("change", () => {
  if (!previewState || previewState.page < previewState.imagePages) return;
  const checked = ui["preview-fwhm"].checked;
  ui["comparison-fwhm"].checked = checked;
  previewState.options.comparisonFwhm = checked;
  showPreviewPage();
});
ui["preview-dialog"].addEventListener("keydown", event => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    changePreviewPage(event.key === "ArrowLeft" ? -1 : 1);
  }
});
ui["preview-dialog"].addEventListener("close", () => { previewState = null; });

ui.export.addEventListener("click", async () => {
  const options = pptOptions();
  if (!options) return;
  exporting = true;
  renderControls();
  announce("正在生成 PowerPoint…");
  try {
    const items = pptItems(options);
    const skipped = images.length - items.length;
    await exportPowerPoint(items, options);
    announce(`已生成 PowerPoint，包含 ${items.length} 张图像。` + (skipped ? `尚未绘制采样线的 ${skipped} 张图像未导出。` : ""));
  } catch (error) {
    announce(`导出失败：${error.message}`, true);
  } finally {
    exporting = false;
    renderControls();
  }
});
new ResizeObserver(drawStages).observe(ui.original.parentElement);
new ResizeObserver(drawStages).observe(ui.zoom.parentElement);
renderPptSettings();
if (location.hash === "#example") loadExample();

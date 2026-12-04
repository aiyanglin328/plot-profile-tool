"use strict";

const pptFont = "Arial";
const imagesPerPptSlide = 4;

function pptFit(box, aspect) {
  const w = Math.min(box.w, box.h * aspect);
  const h = w / aspect;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

function pptText(slide, value, box, options = {}) {
  slide.addText(value, {
    ...box, fontFace: pptFont, fontSize: 14, color: "172432", margin: 0, valign: "mid", ...options
  });
}

function pptLine(slide, shapes, box, a, b, color, name) {
  slide.addShape(shapes.line, {
    x: box.x + Math.min(a.x, b.x) * box.w,
    y: box.y + Math.min(a.y, b.y) * box.h,
    w: Math.abs(a.x - b.x) * box.w,
    h: Math.abs(a.y - b.y) * box.h,
    flipV: (a.x - b.x) * (a.y - b.y) < 0,
    line: { color, width: 1.6, transparency: 0 },
    objectName: name
  });
}

function pptChart(pptx, slide, image, chart, color, name) {
  const points = image.profile.points;
  const { minimum, maximum } = profileExtrema(points);
  slide.addChart(pptx.ChartType.scatter, [
    { name: "距离（px）", values: points.map(point => point.distance) },
    { name: "归一化强度", values: points.map(point => normalizedIntensity(point.value, minimum, maximum)) }
  ], {
    ...chart, objectName: name + "强度曲线", chartColors: [color],
    showLegend: false, showTitle: false, showMarker: false,
    lineSize: 1.7, lineDataSymbol: "none", lineSmooth: false,
    catAxisMinVal: 0, catAxisMaxVal: niceAxis(image.profile.length), catAxisHidden: true,
    valAxisMinVal: 0, valAxisMaxVal: 1, valAxisHidden: true,
    catGridLine: { style: "none" }, valGridLine: { style: "none" }
  });
}

function pptImagePanel(pptx, slide, image, box, pictureOptions) {
  const { source, selection, annotation, presentation } = image;
  const { a, b } = selection.line;
  const { roi } = selection;
  const color = image.color.slice(1).toUpperCase();
  const shapes = pptx.ShapeType;
  const aspect = source.width / source.height;
  const leftWidth = box.w * .435;
  const rightX = box.x + leftWidth + .19;
  const rightWidth = box.w - leftWidth - .19;
  const original = pptFit({ x: box.x, y: box.y + .33, w: leftWidth, h: box.h - .33 }, aspect);
  const zoomHeight = 1.06;
  const zoomBox = pptFit({ x: rightX, y: box.y + .33, w: rightWidth * .45, h: zoomHeight }, aspect * roi.w / roi.h);
  const picture = pictureOptions(presentation?.display ?? source);
  const name = image.name + " / ";

  slide.addImage({ ...original, ...picture, objectName: name + "原图" });
  slide.addShape(shapes.rect, {
    x: original.x + roi.x * original.w, y: original.y + roi.y * original.h,
    w: roi.w * original.w, h: roi.h * original.h,
    line: { color, width: 1.4 }, objectName: name + "选区框"
  });
  pptLine(slide, shapes, original, a, b, color, name + "原图采样线");
  const inset = Math.min(.11, original.w * .07, original.h * .10);
  const titleHeight = Math.min(.25, original.h - 2 * inset);
  pptText(slide, image.name, {
    x: original.x + inset, y: original.y + inset, w: original.w - 2 * inset, h: titleHeight
  }, {
    bold: true, color: "FFFFFF", outline: { color: "172432", size: .45 },
    fontSize: Math.min(15, 60 * titleHeight), fit: "shrink", objectName: name + "标题"
  });
  if (presentation?.bar && original.w >= .4 && original.h >= .3) {
    const { fraction, label } = presentation.bar;
    const right = original.x + original.w - inset;
    const y = original.y + original.h - inset;
    const width = fraction * original.w;
    for (const [color, weight] of [["172432", 3.5], ["FFFFFF", 1.8]]) {
      slide.addShape(shapes.line, {
        x: right - width, y, w: width, h: 0, line: { color, width: weight },
        objectName: name + "比例尺线"
      });
    }
    pptText(slide, label, { x: original.x + inset, y: y - .22, w: original.w - 2 * inset, h: .18 }, {
      align: "right", bold: true, fontSize: 9, color: "FFFFFF", outline: { color: "172432", size: .55 },
      fit: "shrink", objectName: name + "比例尺标注"
    });
  }

  const fullW = zoomBox.w / roi.w;
  const fullH = zoomBox.h / roi.h;
  slide.addImage({
    ...picture, x: zoomBox.x, y: zoomBox.y, w: fullW, h: fullH,
    sizing: { type: "crop", x: roi.x * fullW, y: roi.y * fullH, w: zoomBox.w, h: zoomBox.h },
    // The bundled writer maps this to the picture's native outline.
    border: { color, width: 1.2 },
    objectName: name + "局部放大"
  });
  const local = point => ({ x: (point.x - roi.x) / roi.w, y: (point.y - roi.y) / roi.h });
  pptLine(slide, shapes, zoomBox, local(a), local(b), color, name + "局部采样线");

  if (annotation) {
    const labelX = rightX + rightWidth * .45 + .11;
    const labelW = rightWidth * .55 - .11;
    const labelY = box.y + (annotation.heading ? .72 : .43);
    if (annotation.heading) {
      pptText(slide, "局部放大", { x: labelX, y: box.y + .43, w: labelW, h: .24 }, {
        fontSize: 11, color, bold: true, objectName: name + "局部标签"
      });
    }
    const [roiX, roiY, roiWidth, roiHeight] = annotation.coordinates;
    pptText(slide, `${roiX}, ${roiY}\n${roiWidth}, ${roiHeight}`, {
      x: labelX, y: labelY, w: labelW, h: .35
    }, { fontSize: 9, fit: "shrink", objectName: name + "选区坐标和尺寸" });
    pptText(slide, `采样线长 ${annotation.length} px`, {
      x: labelX, y: labelY + .39, w: labelW, h: .21
    }, { fontSize: 8.5, color: "526573", fit: "shrink", objectName: name + "采样线长度" });
  }
  const chartY = box.y + .33 + zoomHeight + .10;
  const chartBox = { x: rightX, y: chartY, w: rightWidth, h: box.y + box.h - chartY };
  if (presentation?.fitChart) {
    const chart = presentation.fitChart;
    slide.addImage({
      ...pptFit(chartBox, chart.width / chart.height), ...pictureOptions(chart),
      objectName: name + "强度散点与高斯拟合"
    });
  } else {
    pptChart(pptx, slide, image, chartBox, color, name);
  }
}

function addImageSlide(pptx, page, pictureOptions = source => ({ data: source.toDataURL("image/png") })) {
  const slide = pptx.addSlide();
  pptText(slide, "线强度分析", { x: .43, y: .30, w: 12.46, h: .43 }, {
    fontSize: 25, bold: true, objectName: "幻灯片标题"
  });
  page.forEach((image, slot) => {
    const box = { x: .43 + (slot % 2) * 6.36, y: .91 + Math.floor(slot / 2) * 3.24, w: 6.10, h: 3.08 };
    pptImagePanel(pptx, slide, image, box, pictureOptions);
  });
}

function addImageSlides(pptx, items) {
  for (let index = 0; index < items.length; index += imagesPerPptSlide) {
    addImageSlide(pptx, items.slice(index, index + imagesPerPptSlide));
  }
}

function profileExtrema(points) {
  let minimum = points[0];
  let maximum = minimum;
  for (const point of points) {
    if (point.value < minimum.value) minimum = point;
    if (point.value > maximum.value) maximum = point;
  }
  return { minimum, maximum };
}

function normalizedIntensity(value, minimum, maximum) {
  const range = maximum.value - minimum.value;
  return range === 0 ? 0 : clamp((value - minimum.value) / range, 0, 1);
}

function comparisonFitData(items, scale, unit, axisTitle) {
  const data = [];
  const scatterPairs = [];
  const colors = [];
  let xMax = 0;
  let yMin = 0;
  let yMax = 1;
  function addSeries(name, distances, values, color, style) {
    data.push({ name: `${name} / ${axisTitle}`, values: distances }, { name, values });
    scatterPairs.push(style);
    colors.push(color);
  }
  for (const { name, profile, comparisonLength = profile.length, color } of items) {
    const length = comparisonLength * scale;
    const toDistance = original => original / profile.length * length;
    xMax = Math.max(xMax, length);
    const { minimum, maximum } = profileExtrema(profile.points);
    const fit = fwhmFit(profile);
    const width = fit ? toDistance(fit.fwhm) : 0;
    const label = width > 0 && Number.isFinite(width) ? `${tick(width)} ${unit}` : "无有效拟合";
    addSeries(`${name} · FWHM ${label}`,
      profile.points.map(point => toDistance(point.distance)),
      profile.points.map(point => normalizedIntensity(point.value, minimum, maximum)), color, { markers: true });
    if (!fit) continue;

    const leftHalf = fit.center - fit.fwhm / 2;
    const rightHalf = fit.center + fit.fwhm / 2;
    const range = maximum.value - minimum.value;
    const normalizeFit = value => (value - minimum.value) / range;
    // Resolve peaks narrower than one step of the full-length drawing grid.
    const distances = [...new Set([
      leftHalf, rightHalf,
      ...Array.from({ length: 241 }, (_, i) => profile.length * i / 240),
      ...Array.from({ length: 81 }, (_, i) => clamp(fit.center + (i - 40) * fit.sigma / 8, 0, profile.length))
    ])].sort((a, b) => a - b);
    const values = distances.map(distance => normalizeFit(gaussianValue(fit, distance)));
    yMin = Math.min(yMin, ...values);
    yMax = Math.max(yMax, ...values);
    addSeries(`${name} · 高斯拟合`, distances.map(toDistance), values, color, { markers: false });
    const halfHeight = normalizeFit(fit.baseline + fit.amplitude / 2);
    addSeries(`${name} · 半高宽标线`, [toDistance(leftHalf), toDistance(rightHalf)],
      [halfHeight, halfHeight], color, { markers: false, dashed: true });
  }
  return {
    data, scatterPairs, colors, axisTitle, xMax,
    yMin: Math.floor((yMin + .001) * 4) / 4,
    yMax: Math.ceil((yMax - .001) * 4) / 4
  };
}

function comparisonData(items, pixelSize, comparisonFwhm = false) {
  // PowerPoint scatter series share the distance column produced by PptxGenJS.
  const unit = pixelSize === null ? "px" : "µm";
  const scale = pixelSize ?? 1;
  const axisTitle = `Distance (${unit})`;
  if (comparisonFwhm) return comparisonFitData(items, scale, unit, axisTitle);
  const profiles = items.map(({ name, profile, comparisonLength = profile.length }) => {
    const points = comparisonLength === profile.length ? profile.points : profile.points.map(point => ({
      value: point.value, distance: point.distance / profile.length * comparisonLength
    }));
    return { name, length: comparisonLength, points, ...profileExtrema(points) };
  });
  const longest = profiles.reduce((max, profile) => {
    const denser = profile.length === max.length && profile.points.length > max.points.length;
    return profile.length > max.length || denser ? profile : max;
  });
  const distances = [...new Set([
    ...longest.points.map(point => point.distance),
    ...profiles.flatMap(({ length, minimum, maximum }) => [length, minimum.distance, maximum.distance])
  ])].sort((a, b) => a - b);
  const xValues = distances.map(distance => distance * scale);
  const xMax = xValues.at(-1);
  if (!Number.isFinite(xMax) || xMax / 4 <= 0) throw new Error("像素尺寸换算后的距离超出图表范围");
  const series = profiles.map(({ name, length, points, minimum, maximum }) => {
    let index = 0;
    const values = distances.map(distance => {
      if (distance > length) return null;
      while (index < points.length - 2 && points[index + 1].distance < distance) index++;
      const a = points[index];
      const b = points[index + 1];
      const t = (distance - a.distance) / (b.distance - a.distance);
      const value = a.value + (b.value - a.value) * t;
      return normalizedIntensity(value, minimum, maximum);
    });
    return { name, values };
  });
  return { data: [{ name: axisTitle, values: xValues }, ...series], axisTitle, xMax };
}

const distanceAxisDigits = majorUnit => Math.max(2, Math.ceil(-Math.log10(majorUnit)));

function addComparisonSlide(pptx, items, { pixelSize, comparisonFwhm }) {
  const { data, axisTitle, xMax, scatterPairs, colors, yMin = 0, yMax = 1 } = comparisonData(items, pixelSize, comparisonFwhm);
  if (!Number.isFinite(xMax) || xMax / 4 <= 0) throw new Error("像素尺寸换算后的距离超出图表范围");
  const ticks = pixelSize === null ? clamp(Math.round(xMax), 1, 4) : 4;
  const step = xMax / ticks;
  const digits = distanceAxisDigits(step);
  const distanceFormat = pixelSize === null ? "0" : (digits <= 6 ? "0." + "0".repeat(digits) : "General");
  const chartWidth = 12.06;
  const legendFontSize = 13;
  const font = document.createElement("canvas").getContext("2d");
  font.font = `${legendFontSize}pt "${pptFont}", "Microsoft YaHei", sans-serif`;
  const legendSeries = scatterPairs
    ? data.filter((_, column) => column % 2 === 1 && scatterPairs[(column - 1) / 2].markers)
    : data.slice(1);
  const nameWidth = legendSeries.reduce((width, { name }) => Math.max(width, font.measureText(name).width * .75), 0);
  const legendLayout = { x: Math.max(.15, .95 - (nameWidth + 41) / (chartWidth * 72)), y: .045 };
  const slide = pptx.addSlide();
  pptText(slide, "归一化强度对比", { x: .43, y: .30, w: 12.46, h: .43 }, {
    fontSize: 25, bold: true, objectName: "幻灯片标题"
  });
  if (comparisonFwhm) {
    pptText(slide, "● 采样点     ━ 高斯拟合     ┄ 半高宽", { x: 7.8, y: .34, w: 4.75, h: .32 }, {
      align: "right", fontSize: 12, color: "526573", objectName: "散点与拟合说明"
    });
  }
  slide.addChart(pptx.ChartType.scatter, data, {
    x: .62, y: 1.02, w: chartWidth, h: 5.96,
    objectName: "归一化强度对比图",
    chartColors: (colors ?? items.map(image => image.color)).map(color => color.slice(1).toUpperCase()),
    scatterPairs,
    showTitle: false, showLegend: items.length > 1 || comparisonFwhm, legendPos: "tr", legendOverlay: true, legendLayout,
    legendFontSize, legendFontFace: pptFont,
    showMarker: false, lineDataSymbol: "none", lineSmooth: false, lineSize: 2.5,
    displayBlanksAs: "gap",
    catAxisMinVal: 0, catAxisMaxVal: xMax, catAxisMajorUnit: step,
    valAxisMinVal: yMin, valAxisMaxVal: yMax, valAxisMajorUnit: yMin < 0 || yMax > 1 ? .25 : .5,
    // The local bundle keeps explicit scatter-axis formats independent of worksheet cells.
    catAxes: [{ valAxisLabelFormatCode: distanceFormat }], valAxes: [{}],
    catAxisLineShow: true, valAxisLineShow: true, catAxisLineSize: 1.3, valAxisLineSize: 1.3,
    catAxisLineColor: "25313B", valAxisLineColor: "25313B",
    catAxisLabelFontSize: 14, valAxisLabelFontSize: 14,
    catAxisLabelFontFace: pptFont, valAxisLabelFontFace: pptFont,
    catAxisLabelColor: "25313B", valAxisLabelColor: "25313B",
    catAxisMajorTickMark: "in", valAxisMajorTickMark: "in",
    catGridLine: { style: "none" }, valGridLine: { style: "dot", color: "9EABAC", size: 1.2 },
    showCatAxisTitle: true, catAxisTitle: axisTitle, catAxisTitleFontSize: 17, catAxisTitleFontFace: pptFont,
    showValAxisTitle: true, valAxisTitle: "Normalized intensity", valAxisTitleFontSize: 17, valAxisTitleFontFace: pptFont
  });
  const reference = items[0].distanceReference;
  const distanceNote = reference ? `针对已对齐的异尺寸图，距离换算到 ${reference} 的像素坐标系。` : "";
  const plotNote = comparisonFwhm
    ? "散点来自各图的原始采样点。同色实线为单峰高斯拟合，虚线连接两个半高点，FWHM 使用横轴的距离基准和单位。"
    : "各曲线使用同一距离采样网格，曲线在原采样线终点结束。";
  slide.addNotes("每条曲线独立进行最小–最大归一化，即（I − 最小值）/（最大值 − 最小值）。恒定曲线记为 0。" + plotNote + distanceNote);
}

async function exportPowerPoint(items, options) {
  const { style } = options;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = "线强度分析";
  pptx.lang = "zh-CN";
  pptx.theme = { headFontFace: pptFont, bodyFontFace: pptFont, lang: "zh-CN" };
  if (style !== "comparison") addImageSlides(pptx, items);
  if (style !== "panels") addComparisonSlide(pptx, items, options);
  const fileName = style === "comparison" ? "归一化强度对比.pptx" : "线强度分析.pptx";
  await pptx.writeFile({ fileName });
}

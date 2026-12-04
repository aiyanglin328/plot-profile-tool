"use strict";

const previewPixelsPerInch = 96;
const previewPx = inches => inches * previewPixelsPerInch;
const previewPoint = points => points * 4 / 3;
const previewFontFamily = `"${pptFont}", "Microsoft YaHei", sans-serif`;

class SlidePreview {
  constructor(canvas) {
    this.ctx = canvas.getContext("2d");
    this.ctx.fillStyle = "#fff";
    this.ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  addText(value, { x, y, w, h, fontSize, bold, color, outline, align = "left" }) {
    const ctx = this.ctx;
    const lines = value.split("\n");
    const size = Math.min(previewPoint(fontSize), previewPx(h) / lines.length);
    ctx.fillStyle = "#" + color;
    ctx.font = `${bold ? "bold " : ""}${size}px ${previewFontFamily}`;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    const textX = previewPx(align === "right" ? x + w : x);
    lines.forEach((line, index) => {
      const mid = previewPx(y + h / 2) + (index - (lines.length - 1) / 2) * size;
      if (outline) {
        ctx.strokeStyle = "#" + outline.color;
        ctx.lineWidth = previewPoint(outline.size);
        ctx.strokeText(line, textX, mid, previewPx(w));
      }
      ctx.fillText(line, textX, mid, previewPx(w));
    });
  }

  addImage({ source, x, y, w, h, sizing, border }) {
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    if (sizing) {
      ctx.drawImage(source,
        sizing.x / w * source.width, sizing.y / h * source.height,
        sizing.w / w * source.width, sizing.h / h * source.height,
        previewPx(x), previewPx(y), previewPx(sizing.w), previewPx(sizing.h));
    } else {
      ctx.drawImage(source, previewPx(x), previewPx(y), previewPx(w), previewPx(h));
    }
    if (border) {
      ctx.strokeStyle = "#" + border.color;
      ctx.lineWidth = previewPoint(border.width);
      ctx.strokeRect(previewPx(x), previewPx(y), previewPx(sizing?.w ?? w), previewPx(sizing?.h ?? h));
    }
  }

  addShape(shape, { x, y, w, h, flipV, line }) {
    const ctx = this.ctx;
    const left = previewPx(x);
    const top = previewPx(y);
    const width = previewPx(w);
    const height = previewPx(h);
    ctx.strokeStyle = "#" + line.color;
    ctx.lineWidth = previewPoint(line.width);
    if (shape === "rect") {
      ctx.strokeRect(left, top, width, height);
    } else {
      ctx.beginPath();
      ctx.moveTo(left, top + (flipV ? height : 0));
      ctx.lineTo(left + width, top + (flipV ? 0 : height));
      ctx.stroke();
    }
  }

  addChart(_chartType, data, options) {
    const ctx = this.ctx;
    const axes = !options.catAxisHidden;
    const left = previewPx(options.x + (axes ? .92 : .16));
    const top = previewPx(options.y + (axes ? .18 : .16));
    const right = previewPx(options.x + options.w - (axes ? .25 : .19));
    const bottom = previewPx(options.y + options.h - (axes ? .77 : .16));
    const width = right - left;
    const height = bottom - top;
    const xPosition = value => left + (value - options.catAxisMinVal) / (options.catAxisMaxVal - options.catAxisMinVal) * width;
    const yPosition = value => bottom - (value - options.valAxisMinVal) / (options.valAxisMaxVal - options.valAxisMinVal) * height;
    if (axes) this.drawAxes(options, { left, top, right, bottom, xPosition, yPosition });
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 2, top - 2, width + 4, height + 4);
    ctx.clip();
    const { scatterPairs } = options;
    const series = scatterPairs ? data.filter((_, column) => column % 2 === 1) : data.slice(1);
    series.forEach(({ values }, index) => {
      const { markers, dashed } = scatterPairs?.[index] ?? {};
      const distances = data[scatterPairs ? index * 2 : 0].values;
      ctx.strokeStyle = "#" + options.chartColors[index];
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = previewPoint(scatterPairs ? (dashed ? 1.25 : 1.7) : options.lineSize);
      ctx.setLineDash(dashed ? [6, 4] : []);
      ctx.lineJoin = "round";
      ctx.beginPath();
      let connected = false;
      values.forEach((value, point) => {
        if (value === null) {
          connected = false;
          return;
        }
        const x = xPosition(distances[point]);
        const y = yPosition(value);
        if (markers) {
          ctx.moveTo(x + 2, y);
          ctx.arc(x, y, 2, 0, Math.PI * 2);
        } else if (connected) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        connected = true;
      });
      if (markers) ctx.fill();
      else ctx.stroke();
    });
    ctx.restore();
    if (options.showLegend) {
      const anchor = options.legendLayout;
      const x = previewPx(options.x + options.w * anchor.x);
      const y = previewPx(options.y + options.h * anchor.y) + 8;
      const entries = series.map(({ name }, index) => ({ name, color: options.chartColors[index] }))
        .filter((_, index) => !scatterPairs || scatterPairs[index].markers);
      this.drawLegend(entries, x, y, right - x - 9, bottom - y, Boolean(scatterPairs));
    }
  }

  drawAxes(options, { left, top, right, bottom, xPosition, yPosition }) {
    const ctx = this.ctx;
    const axisColor = "#" + options.catAxisLineColor;
    ctx.fillStyle = axisColor;
    ctx.font = `${previewPoint(options.valAxisLabelFontSize)}px ${previewFontFamily}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const yMarks = Math.round((options.valAxisMaxVal - options.valAxisMinVal) / options.valAxisMajorUnit);
    for (let index = 0; index <= yMarks; index++) {
      const value = options.valAxisMinVal + options.valAxisMajorUnit * index;
      const y = yPosition(value);
      ctx.fillText(tick(value), left - 14, y);
      if (!index) continue;
      ctx.save();
      ctx.strokeStyle = "#" + options.valGridLine.color;
      ctx.lineWidth = previewPoint(options.valGridLine.size);
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = previewPoint(options.catAxisLineSize);
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(left, bottom);
    ctx.lineTo(right, bottom);
    ctx.stroke();
    ctx.textAlign = "center";
    const [axis] = options.catAxes;
    const format = axis.valAxisLabelFormatCode;
    const digits = format === "0" ? 0 : format.length - 2;
    const marks = Math.round((options.catAxisMaxVal - options.catAxisMinVal) / options.catAxisMajorUnit);
    for (let index = 0; index <= marks; index++) {
      const value = index === marks ? options.catAxisMaxVal : options.catAxisMinVal + options.catAxisMajorUnit * index;
      const x = xPosition(value);
      const label = format === "General" ? tick(value) : Number(value.toFixed(digits)).toString();
      ctx.fillText(label, x, bottom + 21);
    }
    ctx.font = `${previewPoint(options.catAxisTitleFontSize)}px ${previewFontFamily}`;
    ctx.fillText(options.catAxisTitle, (left + right) / 2, bottom + 54);
    ctx.save();
    ctx.translate(left - 60, (top + bottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(options.valAxisTitle, 0, 0);
    ctx.restore();
  }

  drawLegend(series, x, y, width, height, markers) {
    const ctx = this.ctx;
    const spacing = Math.min(25, height / series.length);
    ctx.font = `${Math.min(17, spacing * .72)}px ${previewFontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    series.forEach(({ name, color }, index) => {
      const row = y + index * spacing;
      ctx.fillStyle = "#" + color;
      if (markers) {
        ctx.beginPath();
        ctx.arc(x + 11.5, row, 2.7, 0, 2 * Math.PI);
        ctx.fill();
      } else ctx.fillRect(x, row - 1.5, 23, 3);
      ctx.fillStyle = "#172432";
      ctx.fillText(name, x + 30, row, width - 30);
    });
  }

  addNotes() {}
}

function renderPptPreview(canvas, items, options, page, imagePages) {
  const slide = new SlidePreview(canvas);
  const preview = { addSlide: () => slide, ShapeType: { rect: "rect", line: "line" }, ChartType: { scatter: "scatter" } };
  if (page >= imagePages) {
    addComparisonSlide(preview, items, options);
  } else {
    const start = page * imagesPerPptSlide;
    addImageSlide(preview, items.slice(start, start + imagesPerPptSlide), source => ({ source }));
  }
}

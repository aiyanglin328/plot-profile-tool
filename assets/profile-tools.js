"use strict";

// Fire and Ice use ImageJ's control points and 256-entry interpolation.
// https://imagej.net/ij/developer/source/ij/plugin/LutLoader.java.html
const imageJColorRamps = {
  fire: [
    [0,0,1,25,49,73,98,122,146,162,173,184,195,207,217,229,240,252,255,255,255,255,255,255,255,255,255,255,255,255,255,255],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,14,35,57,79,101,117,133,147,161,175,190,205,219,234,248,255,255,255,255],
    [0,61,96,130,165,192,220,227,210,181,151,122,93,64,35,5,0,0,0,0,0,0,0,0,0,0,0,35,98,160,223,255]
  ],
  ice: [
    [0,0,0,0,0,0,19,29,50,48,79,112,134,158,186,201,217,229,242,250,250,250,250,251,250,250,250,250,251,251,243,230],
    [156,165,176,184,190,196,193,184,171,162,146,125,107,93,81,87,92,97,95,93,93,90,85,69,64,54,47,35,19,0,4,0],
    [140,147,158,166,170,176,209,220,234,225,236,246,250,251,250,250,245,230,230,222,202,180,163,142,123,114,106,94,84,64,26,27]
  ]
};
// ImageJ's Cyan Hot.lut stores three 256-byte RGB channels.
// https://imagej.net/ij/images/luts-mbf/Cyan%20Hot.lut
const cyanHotBytes = atob(
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgUICw4RFBcaHSAjJiksLzI1ODs+QURHSk1QU1ZZXF9iZWhrbnF0d3p9gIOG" +
  "iYyPkpWYm56hpKeqrbCztrm8v8LFyMvO0dTX2t3g4+bp7O/y9fj7/wABAgQFBwgKCwwODxESFBUXGBkbHB4fISIkJSYoKSss" +
  "Li8xMjM1Njg5Ozw9P0BCQ0VGSElKTE1PUFJTVVZXWVpcXV9gYmNkZmdpamxtbnBxc3R2d3t7fH5/gYKEhYeIioyNj5CSk5WW" +
  "mJmbnZ6goaOkpqepqqyur7GytLW3uLq7vb/AwsPFxsjJy8zO0NHT1NbX2drc3t/h4uTl5+jq6+3v8PLz9fb4+fv/////////" +
  "////////////////////////////////////////////////////////////////////////////////////////////////" +
  "//////////8AAgUICw4RFBcaHSAjJiksLzI1ODs+QURHSk1QU1ZZXF9iZWhrbnF0d3p9gIOGiYyPkpWYm56hpKeqrbCztrm8" +
  "v8LFyMvO0dTX2t3g4+bp7O/y9fj/////////////////////////////////////////////////////////////////////" +
  "////////////////////////////////////////////////////////////////////////////////////////////////" +
  "////////////////////////////////////////////////////////////////"
);
const lutChannels = { grays: 7, red: 4, green: 2, blue: 1, cyan: 3, magenta: 5, yellow: 6 };

function imageJLookup(name) {
  return Array.from({ length: 256 }, (_, index) => {
    if (name === "cyan-hot") return [0, 256, 512].map(offset => cyanHotBytes.charCodeAt(index + offset));
    const ramp = imageJColorRamps[name];
    if (ramp) {
      const position = index * ramp[0].length / 256;
      const start = Math.floor(position);
      const end = Math.min(start + 1, ramp[0].length - 1);
      const fraction = position - start;
      return ramp.map(channel => Math.trunc(channel[start] * (1 - fraction) + channel[end] * fraction));
    }
    if (name === "spectrum") {
      const hue = index / 255 * 6;
      return [0, 4, 2].map(offset => {
        const channel = (hue + offset) % 6;
        return Math.round(255 * clamp(Math.abs(channel - 3) - 1, 0, 1));
      });
    }
    return [4, 2, 1].map(bit => (lutChannels[name] & bit) ? index : 0);
  });
}

function colorizedImage(source, name) {
  const canvas = newCanvas(source.width, source.height);
  const ctx = getContext(canvas);
  const pixels = getContext(source).getImageData(0, 0, source.width, source.height);
  const lookup = imageJLookup(name);
  const { data } = pixels;
  for (let offset = 0; offset < data.length; offset += 4) {
    const shade = Math.round(rgbIntensity(data[offset], data[offset + 1], data[offset + 2]));
    const rgb = lookup[shade];
    data[offset] = rgb[0];
    data[offset + 1] = rgb[1];
    data[offset + 2] = rgb[2];
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

function scaleBar(visiblePixels, pixelSize) {
  const scale = pixelSize ?? 1;
  const target = visiblePixels / 4 * scale;
  if (!(target > 0) || !Number.isFinite(target)) return null;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const value = ([5, 2, 1].find(step => step * magnitude <= target) ?? 1) * magnitude;
  const fraction = value / scale / visiblePixels;
  if (!(fraction > 0) || !Number.isFinite(fraction)) return null;
  return { fraction, label: `${tick(value)} ${pixelSize === null ? "px" : "µm"}` };
}

const gaussianHalfWidth = Math.sqrt(2 * Math.log(2));
const gaussianShape = (x, center, sigma) => Math.exp(-.5 * ((x - center) / sigma) ** 2);
const gaussianValue = (fit, distance) => fit.baseline + fit.amplitude * gaussianShape(distance, fit.center, fit.sigma);

function fitGaussian({ points, length }) {
  if (points.length < 5) return null;
  const { minimum, maximum } = profileExtrema(points);
  const range = maximum.value - minimum.value;
  if (!(range > 0)) return null;
  const values = points.map(point => (point.value - minimum.value) / range);
  const count = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / count;
  const centered = values.map(value => value - mean);
  const variation = centered.reduce((sum, value) => sum + value ** 2, 0);
  const spacing = 1 / (count - 1);
  const smallestSigma = spacing / (2 * gaussianHalfWidth);

  // For each center and width, solve the linear baseline and amplitude by least squares.
  function candidate(center, logSigma) {
    const sigma = Math.exp(logSigma);
    if (center < 0 || center > 1 || sigma < smallestSigma * .999999 || sigma > 1) return null;
    let sum = 0;
    let squares = 0;
    let covariance = 0;
    for (let index = 0; index < count; index++) {
      const shape = gaussianShape(index * spacing, center, sigma);
      sum += shape;
      squares += shape * shape;
      covariance += centered[index] * shape;
    }
    const variance = squares - sum * sum / count;
    if (covariance <= 0 || variance <= 0) return null;
    const amplitude = covariance / variance;
    return { center, logSigma, sigma, amplitude, baseline: mean - amplitude * sum / count,
      rSquared: covariance * amplitude / variation };
  }

  const peak = maximum.distance / length;
  let best = null;
  const consider = (center, logSigma) => {
    const next = candidate(center, logSigma);
    if (next && (!best || next.rSquared > best.rSquared)) best = next;
  };
  for (let width = smallestSigma; width <= 1; width *= 1.8) {
    consider(peak, Math.log(width));
    consider(clamp(peak - width / 2, 0, 1), Math.log(width));
    consider(clamp(peak + width / 2, 0, 1), Math.log(width));
  }
  if (!best) return null;
  let centerStep = Math.max(spacing, best.sigma / 3);
  let widthStep = .3;
  for (let iteration = 0; iteration < 45 && widthStep > .0001; iteration++) {
    const previous = best;
    for (const direction of [-1, 1]) {
      consider(previous.center + direction * centerStep, previous.logSigma);
      consider(previous.center, previous.logSigma + direction * widthStep);
    }
    if (best === previous) {
      centerStep /= 2;
      widthStep /= 2;
    }
  }
  const halfWidth = best.sigma * gaussianHalfWidth;
  if (best.rSquared < .5 || best.center - halfWidth < 0 || best.center + halfWidth > 1) return null;
  return {
    baseline: minimum.value + best.baseline * range,
    amplitude: best.amplitude * range,
    center: best.center * length,
    sigma: best.sigma * length,
    fwhm: halfWidth * 2 * length,
    rSquared: Math.min(1, best.rSquared)
  };
}

function fwhmFit(profile) {
  if (!("fit" in profile)) profile.fit = fitGaussian(profile);
  return profile.fit;
}

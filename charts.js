/*
 * Zero-dependency SVG chart primitives for the resistance sandbox.
 * Kept separate from app.js so model logic, analysis and rendering can be
 * tested independently.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ResistanceCharts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function niceLinearCeil(value) {
    if (!(value > 0)) {
      return 1;
    }
    const exponent = Math.floor(Math.log10(value));
    const fraction = value / Math.pow(10, exponent);
    const candidates = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    const nice = candidates.find((candidate) => fraction <= candidate + 1e-12) || 10;
    return nice * Math.pow(10, exponent);
  }

  function linearTicks(min, max, count) {
    const n = Math.max(2, count || 5);
    const values = [];
    for (let i = 0; i < n; i += 1) {
      values.push(min + ((max - min) * i) / (n - 1));
    }
    return values;
  }

  function logTicks(min, max) {
    const ticks = [];
    const start = Math.ceil(Math.log10(min) - 1e-12);
    const end = Math.floor(Math.log10(max) + 1e-12);
    for (let exponent = start; exponent <= end; exponent += 1) {
      ticks.push(Math.pow(10, exponent));
    }
    return ticks;
  }

  function geometry(wrap, config) {
    const width = Math.max(220, Math.floor(wrap.clientWidth || 300));
    const compact = width < 470;
    const height = compact ? config.heightCompact || 240 : config.height || 300;
    const margins = {
      top: 14,
      right: compact ? 10 : 16,
      bottom: 34,
      left: compact ? config.compactLeft || 46 : config.left || 56
    };
    return {
      width,
      height,
      compact,
      margins,
      plotWidth: width - margins.left - margins.right,
      plotHeight: height - margins.top - margins.bottom
    };
  }

  function segments(points, key, valid) {
    const result = [];
    let current = [];
    for (const point of points) {
      const value = point[key];
      if (valid(value)) {
        current.push({ point, value });
      } else if (current.length > 0) {
        result.push(current);
        current = [];
      }
    }
    if (current.length > 0) {
      result.push(current);
    }
    return result;
  }

  function linePath(points, key, xScale, yScale, valid) {
    return segments(points, key, valid)
      .map((segment) =>
        segment
          .map((entry, index) => {
            const command = index === 0 ? 'M' : 'L';
            return (
              command +
              xScale(entry.point.x).toFixed(2) +
              ',' +
              yScale(entry.value).toFixed(2)
            );
          })
          .join(' ')
      )
      .filter(Boolean)
      .join(' ');
  }

  function areaFromLine(points, key, xScale, yScale, baselineY, valid) {
    const parts = [];
    for (const segment of segments(points, key, valid)) {
      if (segment.length < 2) {
        continue;
      }
      const top = segment
        .map((entry, index) => {
          const command = index === 0 ? 'M' : 'L';
          return (
            command +
            xScale(entry.point.x).toFixed(2) +
            ',' +
            yScale(entry.value).toFixed(2)
          );
        })
        .join(' ');
      const last = segment[segment.length - 1];
      const first = segment[0];
      parts.push(
        top +
          ' L ' +
          xScale(last.point.x).toFixed(2) +
          ' ' +
          baselineY.toFixed(2) +
          ' L ' +
          xScale(first.point.x).toFixed(2) +
          ' ' +
          baselineY.toFixed(2) +
          ' Z'
      );
    }
    return parts.join(' ');
  }

  function bandPath(points, lowerKey, upperKey, xScale, yScale, validLow, validHigh) {
    const parts = [];
    const len = points.length;
    let i = 0;
    while (i < len) {
      if (!(validLow(points[i][lowerKey]) && validHigh(points[i][upperKey]))) {
        i += 1;
        continue;
      }
      const start = i;
      while (
        i < len &&
        validLow(points[i][lowerKey]) &&
        validHigh(points[i][upperKey])
      ) {
        i += 1;
      }
      const end = i;
      if (end - start >= 2) {
        const upper = points
          .slice(start, end)
          .map((point, index) => {
            const command = index === 0 ? 'M' : 'L';
            return (
              command +
              xScale(point.x).toFixed(2) +
              ',' +
              yScale(point[upperKey]).toFixed(2)
            );
          })
          .join(' ');
        const lower = points
          .slice(start, end)
          .reverse()
          .map((point) => {
            return (
              'L' +
              xScale(point.x).toFixed(2) +
              ',' +
              yScale(point[lowerKey]).toFixed(2)
            );
          })
          .join(' ');
        parts.push(upper + ' ' + lower + ' Z');
      }
    }
    return parts.join(' ');
  }

  /**
   * Generic x-y line/band chart.
   * points: [{x, seriesKey: number|null, ...}]
   * series: [{key,label,color,width,dash?,area?,bandLowKey?,bandHighKey?}]
   */
  function drawXYChart(wrap, config) {
    const geo = geometry(wrap, config);
    const { width, height, margins } = geo;
    const plotRight = margins.left + geo.plotWidth;
    const plotBottom = margins.top + geo.plotHeight;
    const xMin = config.xDomain[0];
    const xMax = config.xDomain[1];
    const yLog = config.yType === 'log';
    const ySpan = yLog
      ? Math.log10(config.yMax) - Math.log10(config.yMin)
      : config.yMax - config.yMin;
    const xScale = (value) => margins.left + ((value - xMin) / (xMax - xMin)) * geo.plotWidth;
    const yScale = (value) => {
      const safe = yLog ? Math.max(value, config.yMin) : value;
      const clamped = clamp(safe, config.yMin, config.yMax);
      const ratio = yLog
        ? (Math.log10(config.yMax) - Math.log10(clamped)) / ySpan
        : (config.yMax - clamped) / ySpan;
      return margins.top + ratio * geo.plotHeight;
    };
    const valid = (value) => Number.isFinite(value) && (!yLog || value > 0);
    const points = config.points;
    const yTicks = config.yTicks.filter(
      (tick) => tick >= config.yMin - 1e-12 && tick <= config.yMax + 1e-12
    );
    const showEmptyBands = !!config.showEmptyBands;

    const defs = [];
    const bands = [];
    const areas = [];
    const lines = [];
    const legend = [];
    config.series.forEach((series, index) => {
      const hasData = points.some((point) => valid(point[series.key]));
      const hasBand =
        series.bandLowKey &&
        series.bandHighKey &&
        points.some(
          (point) => valid(point[series.bandLowKey]) && valid(point[series.bandHighKey])
        );
      if (!hasData && !(showEmptyBands && hasBand)) {
        return;
      }
      if (series.bandLowKey && series.bandHighKey && hasBand) {
        const gradientId = config.gradientPrefix + '-band-' + index;
        defs.push(
          '<linearGradient id="' +
            gradientId +
            '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="' +
            series.color +
            '" stop-opacity="0.18"/>' +
            '<stop offset="100%" stop-color="' +
            series.color +
            '" stop-opacity="0.035"/>' +
            '</linearGradient>'
        );
        const path = bandPath(
          points,
          series.bandLowKey,
          series.bandHighKey,
          xScale,
          yScale,
          valid,
          valid
        );
        if (path) {
          bands.push(
            '<path d="' +
              path +
              '" fill="url(#' +
              gradientId +
              ')" class="chart-band-area"/>'
          );
        }
      }
      if (series.area && hasData) {
        const gradientId = config.gradientPrefix + '-area-' + index;
        defs.push(
          '<linearGradient id="' +
            gradientId +
            '" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="' +
            series.color +
            '" stop-opacity="' +
            (series.areaOpacityTop === undefined ? 0.2 : series.areaOpacityTop) +
            '"/>' +
            '<stop offset="100%" stop-color="' +
            series.color +
            '" stop-opacity="' +
            (series.areaOpacityBottom === undefined ? 0.01 : series.areaOpacityBottom) +
            '"/>' +
            '</linearGradient>'
        );
        const area = areaFromLine(points, series.key, xScale, yScale, plotBottom, valid);
        if (area) {
          areas.push(
            '<path d="' +
              area +
              '" fill="url(#' +
              gradientId +
              ')" class="chart-area-fill"/>'
          );
        }
      }
      const path = linePath(points, series.key, xScale, yScale, valid);
      if (path) {
        lines.push(
          '<path d="' +
            path +
            '" class="chart-series-line" fill="none" stroke="' +
            series.color +
            '" stroke-width="' +
            (series.width || 2.5) +
            '"' +
            (series.dash ? ' stroke-dasharray="' + series.dash + '"' : '') +
            '/>'
        );
      }
      legend.push({ label: series.label, color: series.color, dash: series.dash, area: !!series.area });
    });
    if (config.threshold && config.threshold.label) {
      legend.push({ label: config.threshold.label, color: '#bf8738', dash: '5 5', area: false });
    }

    const gridLines = yTicks
      .map((tick) => {
        const y = yScale(tick).toFixed(2);
        return (
          '<line class="chart-gridline" x1="' +
          margins.left +
          '" x2="' +
          plotRight +
          '" y1="' +
          y +
          '" y2="' +
          y +
          '"/>'
        );
      })
      .join('');

    const xTicks = config.xTicks;
    const verticalGrid = xTicks
      .map((tick) => {
        const x = xScale(tick).toFixed(2);
        return (
          '<line class="chart-gridline chart-gridline-v" x1="' +
          x +
          '" x2="' +
          x +
          '" y1="' +
          margins.top +
          '" y2="' +
          plotBottom +
          '"/>'
        );
      })
      .join('');

    const yLabels = yTicks
      .map(
        (tick) =>
          '<text class="chart-tick-label" x="' +
          (margins.left - 8) +
          '" y="' +
          (yScale(tick) + 3.4).toFixed(2) +
          '" text-anchor="end">' +
          config.formatYTick(tick) +
          '</text>'
      )
      .join('');

    const xLabels = xTicks
      .map(
        (tick) =>
          '<text class="chart-tick-label" x="' +
          xScale(tick).toFixed(2) +
          '" y="' +
          (plotBottom + 19) +
          '" text-anchor="middle">' +
          config.formatXTick(tick) +
          '</text>'
      )
      .join('');

    const threshold = config.threshold;
    const thresholdMarkup =
      threshold && Number.isFinite(threshold.value)
        ? '<line class="chart-threshold" x1="' +
          margins.left +
          '" x2="' +
          plotRight +
          '" y1="' +
          yScale(threshold.value).toFixed(2) +
          '" y2="' +
          yScale(threshold.value).toFixed(2) +
          '"/>'
        : '';

    const xAxisTitle = config.xAxisTitle
      ? '<text class="chart-tick-label" x="' +
        plotRight +
        '" y="' +
        (height - 4) +
        '" text-anchor="end">' +
        config.xAxisTitle +
        '</text>'
      : '';

    const svgMarkup =
      '<svg viewBox="0 0 ' +
      width +
      ' ' +
      height +
      '" width="' +
      width +
      '" height="' +
      height +
      '" role="presentation" aria-hidden="true" focusable="false">' +
      '<defs>' +
      defs.join('') +
      '</defs>' +
      gridLines +
      verticalGrid +
      thresholdMarkup +
      areas.join('') +
      bands.join('') +
      lines.join('') +
      '<line class="chart-axisline" x1="' +
      margins.left +
      '" x2="' +
      plotRight +
      '" y1="' +
      plotBottom +
      '" y2="' +
      plotBottom +
      '"/>' +
      yLabels +
      xLabels +
      xAxisTitle +
      '<line class="chart-guide" x1="0" y1="' +
      margins.top +
      '" x2="0" y2="' +
      plotBottom +
      '"/>' +
      '<rect class="chart-hit" x="' +
      margins.left +
      '" y="' +
      margins.top +
      '" width="' +
      geo.plotWidth +
      '" height="' +
      geo.plotHeight +
      '" fill="transparent"/>' +
      '</svg>' +
      '<div class="chart-tooltip" aria-hidden="true"></div>';

    wrap.classList.toggle('is-compact', geo.compact);
    wrap.innerHTML = svgMarkup;
    const legendHost = config.legendHost;
    if (legendHost) {
      legendHost.innerHTML = legend
        .map(
          (item) =>
            '<span><i class="legend-line" style="background:' +
            item.color +
            (item.dash ? ';height:0;border-top:2px dashed ' + item.color : '') +
            '"></i>' +
            item.label +
            '</span>'
        )
        .join('');
    }

    const svg = wrap.querySelector('svg');
    const hit = svg.querySelector('.chart-hit');
    const tooltip = wrap.querySelector('.chart-tooltip');
    const guide = svg.querySelector('.chart-guide');
    function hide() {
      tooltip.classList.remove('is-visible');
      guide.style.opacity = '0';
    }
    function move(event) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) {
        return;
      }
      const pointerX = ((event.clientX - rect.left) / rect.width) * width;
      const xValue = xMin + ((clamp(pointerX, margins.left, plotRight) - margins.left) / geo.plotWidth) * (xMax - xMin);
      const index = clamp(Math.round(((xValue - xMin) / (xMax - xMin)) * (points.length - 1)), 0, points.length - 1);
      const point = points[index];
      const x = xScale(point.x);
      guide.setAttribute('x1', x.toFixed(2));
      guide.setAttribute('x2', x.toFixed(2));
      guide.style.opacity = '1';
      const rows = config.tooltipRows(point);
      tooltip.innerHTML =
        '<strong>' +
        config.xTooltip(point) +
        '</strong>' +
        rows
          .map(
            (row) =>
              '<div class="tip-row"><span class="tip-dot" style="background:' +
              row.color +
              '"></span>' +
              row.label +
              '：' +
              row.value +
              '</div>'
          )
          .join('');
      tooltip.classList.add('is-visible');
      const tipWidth = tooltip.offsetWidth;
      const tipHeight = tooltip.offsetHeight;
      const left = clamp(x, tipWidth / 2 + 4, Math.max(tipWidth / 2 + 4, width - tipWidth / 2 - 4));
      const rowY = rows
        .map((row) => (Number.isFinite(row.y) ? yScale(row.y) : null))
        .filter((value) => Number.isFinite(value));
      const anchorY = rowY.length ? Math.min.apply(null, rowY) : margins.top;
      const above = anchorY - tipHeight - 14 >= 0;
      tooltip.style.left = left + 'px';
      tooltip.style.top = anchorY + 'px';
      tooltip.style.transform = above
        ? 'translate(-50%, calc(-100% - 10px))'
        : 'translate(-50%, 12px)';
    }
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', hide);
    svg.addEventListener('pointerleave', hide);
  }

  /* ------------------------------------------------------------------------
     Heatmap for two-parameter direction analysis
  ------------------------------------------------------------------------ */

  function interpolateColor(a, b, t) {
    const value = clamp(t, 0, 1);
    const r = Math.round(a[0] + (b[0] - a[0]) * value);
    const g = Math.round(a[1] + (b[1] - a[1]) * value);
    const bl = Math.round(a[2] + (b[2] - a[2]) * value);
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
  }

  function heatColor(value, maxAbs, positiveIsGood) {
    const neutral = [246, 242, 231];
    const positive = positiveIsGood ? [13, 104, 88] : [204, 89, 56];
    const negative = positiveIsGood ? [204, 89, 56] : [13, 104, 88];
    if (!(maxAbs > 0)) {
      return 'rgb(246,242,231)';
    }
    if (value >= 0) {
      return interpolateColor(neutral, positive, Math.pow(value / maxAbs, 0.75));
    }
    return interpolateColor(neutral, negative, Math.pow(Math.abs(value) / maxAbs, 0.75));
  }

  function textColorFor(value, maxAbs) {
    return Math.abs(value) / (maxAbs || 1) > 0.58 ? '#fffaf0' : '#24352d';
  }

  /**
   * values is row-major values[yIndex][xIndex].
   */
  function drawHeatmap(wrap, config) {
    const width = Math.max(300, Math.floor(wrap.clientWidth || 500));
    const compact = width < 480;
    const height = compact ? 355 : 400;
    const margins = { top: 16, right: 14, bottom: 47, left: compact ? 58 : 72 };
    const plotWidth = width - margins.left - margins.right;
    const plotHeight = height - margins.top - margins.bottom;
    const nx = config.xs.length;
    const ny = config.ys.length;
    const cellW = plotWidth / nx;
    const cellH = plotHeight / ny;
    const values = config.values;
    let maxAbs = 0;
    for (const row of values) {
      for (const value of row) {
        if (Number.isFinite(value)) {
          maxAbs = Math.max(maxAbs, Math.abs(value));
        }
      }
    }
    const rects = [];
    for (let yi = 0; yi < ny; yi += 1) {
      for (let xi = 0; xi < nx; xi += 1) {
        const value = values[yi][xi];
        const x = margins.left + xi * cellW;
        const y = margins.top + (ny - 1 - yi) * cellH;
        const fill = heatColor(value, maxAbs, config.positiveIsGood);
        const title = config.cellTitle(xi, yi, value);
        rects.push(
          '<rect x="' +
            x.toFixed(2) +
            '" y="' +
            y.toFixed(2) +
            '" width="' +
            (cellW + 0.4).toFixed(2) +
            '" height="' +
            (cellH + 0.4).toFixed(2) +
            '" fill="' +
            fill +
            '"><title>' +
            title +
            '</title></rect>'
        );
        if (nx <= 9 && ny <= 9 && cellW >= 32 && cellH >= 24) {
          const label =
            config.cellLabel ||
            ((v) => (Math.abs(v) < 1e-9 ? '0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2)));
          rects.push(
            '<text x="' +
              (x + cellW / 2).toFixed(2) +
              '" y="' +
              (y + cellH / 2 + 3.5).toFixed(2) +
              '" text-anchor="middle" fill="' +
              textColorFor(value, maxAbs) +
              '" font-size="' +
              (compact ? 8 : 9) +
              '" font-weight="600">' +
              label(value) +
              '</text>'
          );
        }
      }
    }
    const xTickCount = Math.min(3, nx);
    const yTickCount = Math.min(3, ny);
    const xTickIndices = xTickCount === 1 ? [0] : [0, Math.floor((nx - 1) / 2), nx - 1];
    const yTickIndices = yTickCount === 1 ? [0] : [0, Math.floor((ny - 1) / 2), ny - 1];
    const xLabels = xTickIndices
      .map(
        (index) =>
          '<text class="chart-tick-label" x="' +
          (margins.left + index * cellW + cellW / 2).toFixed(2) +
          '" y="' +
          (margins.top + plotHeight + 18) +
          '" text-anchor="middle">' +
          config.formatXTick(config.xs[index]) +
          '</text>'
      )
      .join('');
    const yLabels = yTickIndices
      .map(
        (index) =>
          '<text class="chart-tick-label" x="' +
          (margins.left - 8) +
          '" y="' +
          (margins.top + (ny - 1 - index) * cellH + cellH / 2 + 3.5).toFixed(2) +
          '" text-anchor="end">' +
          config.formatYTick(config.ys[index]) +
          '</text>'
      )
      .join('');
    const xAxisTitle =
      '<text class="chart-tick-label" x="' +
      (margins.left + plotWidth / 2) +
      '" y="' +
      (height - 5) +
      '" text-anchor="middle">' +
      config.xLabel +
      '</text>';
    const yAxisTitle =
      '<text class="chart-tick-label" transform="translate(' +
      (compact ? 12 : 16) +
      ',' +
      (margins.top + plotHeight / 2) +
      ') rotate(-90)" text-anchor="middle">' +
      config.yLabel +
      '</text>';
    const svg =
      '<svg viewBox="0 0 ' +
      width +
      ' ' +
      height +
      '" width="' +
      width +
      '" height="' +
      height +
      '" role="img" aria-label="' +
      config.ariaLabel +
      '">' +
      rects.join('') +
      xLabels +
      yLabels +
      xAxisTitle +
      yAxisTitle +
      '</svg>';
    const legend =
      '<div class="heatmap-legend">' +
      '<span>' +
      config.legendLow +
      '</span>' +
      '<i class="heatmap-gradient ' +
      (config.positiveIsGood ? 'positive-good' : 'positive-bad') +
      '"></i>' +
      '<span>' +
      config.legendHigh +
      '</span>' +
      '</div>' +
      '<div class="heatmap-scale-labels"><span>' +
      (config.negativeLabel || '负向差值') +
      '</span><span>' +
      (config.zeroLabel || '0') +
      '</span><span>' +
      (config.positiveLabel || '正向差值') +
      '</span></div>';
    wrap.innerHTML = svg + legend;
  }

  return {
    niceLinearCeil,
    linearTicks,
    logTicks,
    drawXYChart,
    drawHeatmap
  };
});

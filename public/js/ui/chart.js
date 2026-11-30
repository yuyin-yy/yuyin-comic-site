/**
 * 后台图表封装（依赖 Chart.js 4，只在 admin.html 引入）
 * ---------------------------------------------------------------
 * 为什么后台才用 Chart.js：访客页面保持零依赖优先，而后台是管理员用，
 * 多 200KB（gzip 约 68KB）换来 tooltip / 图例 / 自适应，比手写 SVG 划算。
 *
 * 用法：
 *   YY.chart.bar(host, [{label:'2026-11', value:263}, ...]);
 *   YY.chart.line(host, series);
 *   YY.chart.hbar(host, series, { max: 10 });
 *   YY.chart.doughnut(host, series);
 *   YY.chart.dispose(host);   // 容器被复用/隐藏前销毁实例
 *
 * 约定：series 是 [{ label, value }] 数组；空数组或全 0 时画一句提示，不留空白画布。
 */
(function (window, document) {
  'use strict';

  var YY = window.YY = window.YY || {};

  /* 配色沿用站点视觉基线：强调红打头，其余为低饱和辅助色，
     避免在浅色卡片上过于跳。 */
  var PALETTE = [
    '#e5323f', '#2f4a6d', '#c8a24a', '#3a7d44',
    '#8a6fa8', '#c97a4a', '#4f8a8a', '#8a8a8a'
  ];

  var FONT = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  var instances = new WeakMap();

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** 空数据兜底：不留一张空画布，直接写一行灰字 */
  function empty(host, text) {
    host.innerHTML = '<p class="chart-empty">' + (text || '暂无数据') + '</p>';
    return null;
  }

  function prepare(host) {
    if (!host) return null;
    dispose(host);
    host.innerHTML = '';
    var canvas = document.createElement('canvas');
    host.appendChild(canvas);
    return canvas.getContext('2d');
  }

  /** 销毁容器上挂的旧实例，避免重绘时叠在一起 */
  function dispose(host) {
    if (!host) return;
    var old = instances.get(host);
    if (old) {
      try { old.destroy(); } catch (e) { /* 忽略 */ }
      instances.delete(host);
    }
  }

  function normalize(series) {
    return (series || [])
      .filter(function (x) { return x && isNum(Number(x.value)); })
      .map(function (x) { return { label: String(x.label == null ? '' : x.label), value: Number(x.value) }; });
  }

  /** 统一的基础配置：无边框、浅网格、字号 11 */
  function baseOptions(extra) {
    var opt = {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 320 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#14161c',
          titleFont: { family: FONT, size: 12 },
          bodyFont: { family: FONT, size: 12 },
          padding: 8,
          displayColors: false
        }
      }
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        if (k === 'plugins' || k === 'scales') {
          opt[k] = Object.assign({}, opt[k] || {}, extra[k] || {});
        } else {
          opt[k] = extra[k];
        }
      });
    }
    return opt;
  }

  /** 竖向柱状：适合「按月更新量」这种时间序列 */
  function bar(host, series, opt) {
    var data = normalize(series);
    if (!data.length) return empty(host, (opt && opt.emptyText) || '暂无数据');
    var ctx = prepare(host);
    if (!ctx) return null;

    var inst = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map(function (d) { return d.label; }),
        datasets: [{
          data: data.map(function (d) { return d.value; }),
          backgroundColor: data.map(function (d, i) { return PALETTE[i % PALETTE.length]; }),
          borderRadius: 4,
          maxBarThickness: 34
        }]
      },
      options: baseOptions({
        scales: {
          x: {
            grid: { display: false },
            ticks: { font: { family: FONT, size: 10.5 }, color: '#7a7568', maxRotation: 0, autoSkipPadding: 8 }
          },
          y: {
            beginAtZero: true,
            grid: { color: 'rgba(20,22,28,0.07)' },
            ticks: { font: { family: FONT, size: 10.5 }, color: '#7a7568', precision: 0 }
          }
        }
      })
    });
    instances.set(host, inst);
    return inst;
  }

  /** 折线：适合趋势。默认不填充，点小一点，避免密集时糊成一片 */
  function line(host, series, opt) {
    var data = normalize(series);
    if (!data.length) return empty(host, (opt && opt.emptyText) || '暂无数据');
    var ctx = prepare(host);
    if (!ctx) return null;

    var color = (opt && opt.color) || PALETTE[0];
    var inst = new window.Chart(ctx, {
      type: 'line',
      data: {
        labels: data.map(function (d) { return d.label; }),
        datasets: [{
          data: data.map(function (d) { return d.value; }),
          borderColor: color,
          backgroundColor: 'rgba(229,50,63,0.12)',
          borderWidth: 2,
          pointRadius: 2.5,
          pointHoverRadius: 5,
          tension: 0.3,
          fill: true
        }]
      },
      options: baseOptions({
        scales: {
          x: {
            grid: { display: false },
            ticks: { font: { family: FONT, size: 10.5 }, color: '#7a7568', maxRotation: 0, autoSkipPadding: 10 }
          },
          y: {
            beginAtZero: true,
            grid: { color: 'rgba(20,22,28,0.07)' },
            ticks: { font: { family: FONT, size: 10.5 }, color: '#7a7568', precision: 0 }
          }
        }
      })
    });
    instances.set(host, inst);
    return inst;
  }

  /** 横向条：适合榜单（收藏 Top 10），标签长也不会挤 */
  function hbar(host, series, opt) {
    var data = normalize(series);
    if (!data.length) return empty(host, (opt && opt.emptyText) || '暂无数据');
    var ctx = prepare(host);
    if (!ctx) return null;

    var inst = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map(function (d) { return d.label; }),
        datasets: [{
          data: data.map(function (d) { return d.value; }),
          backgroundColor: PALETTE[0],
          borderRadius: 4,
          maxBarThickness: 18
        }]
      },
      options: baseOptions({
        indexAxis: 'y',
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: 'rgba(20,22,28,0.07)' },
            ticks: { font: { family: FONT, size: 10.5 }, color: '#7a7568', precision: 0 }
          },
          y: {
            grid: { display: false },
            ticks: {
              font: { family: FONT, size: 10.5 },
              color: '#5a5246',
              autoSkip: false,
              callback: function (v) {
                // 标题过长时截断，完整内容留给 tooltip
                var s = String(this.getLabelForValue(v));
                return s.length > 12 ? s.slice(0, 12) + '…' : s;
              }
            }
          }
        }
      })
    });
    instances.set(host, inst);
    return inst;
  }

  /** 环形：适合占比（连载/完结） */
  function doughnut(host, series, opt) {
    var data = normalize(series);
    if (!data.length) return empty(host, (opt && opt.emptyText) || '暂无数据');
    var ctx = prepare(host);
    if (!ctx) return null;

    var inst = new window.Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: data.map(function (d) { return d.label; }),
        datasets: [{
          data: data.map(function (d) { return d.value; }),
          backgroundColor: data.map(function (d, i) { return PALETTE[i % PALETTE.length]; }),
          borderWidth: 2,
          borderColor: '#ffffff'
        }]
      },
      options: baseOptions({
        cutout: '62%',
        plugins: {
          legend: {
            display: true,
            position: 'bottom',
            labels: {
              font: { family: FONT, size: 11 },
              color: '#5a5246',
              boxWidth: 10,
              boxHeight: 10,
              padding: 10,
              usePointStyle: true
            }
          }
        }
      })
    });
    instances.set(host, inst);
    return inst;
  }

  YY.chart = {
    bar: bar,
    line: line,
    hbar: hbar,
    doughnut: doughnut,
    dispose: dispose,
    palette: PALETTE
  };
})(window, document);

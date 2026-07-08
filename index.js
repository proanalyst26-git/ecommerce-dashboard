const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;

// ---------- Load data once at startup ----------
const products = JSON.parse(fs.readFileSync(path.join(__dirname, 'products.json'), 'utf8'));
const inventory = JSON.parse(fs.readFileSync(path.join(__dirname, 'inventory.json'), 'utf8'));
const sales = JSON.parse(fs.readFileSync(path.join(__dirname, 'sales.json'), 'utf8'));
const summary = JSON.parse(fs.readFileSync(path.join(__dirname, 'summary.json'), 'utf8'));

const productBySku = new Map(products.map((p) => [p.sku, p]));

// ---------- Helpers ----------
function lineRevenue(sale) {
  return sale.quantity * sale.price * (1 - sale.discount_percent / 100);
}

function cityForPincode(pincode) {
  if (pincode >= 400000 && pincode <= 400099) return 'Mumbai';
  if (pincode >= 110000 && pincode <= 110099) return 'Delhi';
  return 'Other';
}

function parseYMD(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// reference point for trend windows = latest date present in the sales data
const maxSaleDate = sales.reduce((max, s) => {
  const d = parseYMD(s.date);
  return d > max ? d : max;
}, parseYMD(sales[0].date));

// ---------- API routes ----------
app.get('/api/summary', (req, res) => {
  const totalUnitsSold = sales.reduce((sum, s) => sum + s.quantity, 0);
  res.json({
    total_revenue: summary.total_revenue,
    total_orders: summary.total_orders,
    average_order_value: summary.average_order_value,
    total_units_sold: totalUnitsSold,
  });
});

app.get('/api/sales', (req, res) => {
  const filter = req.query.filter || 'day';
  let labels = [];
  let revenueData = [];
  let ordersData = [];

  if (filter === 'day') {
    for (let i = 6; i >= 0; i--) {
      const d = new Date(maxSaleDate);
      d.setDate(d.getDate() - i);
      const dateStr = ymd(d);
      const daySales = sales.filter((s) => s.date === dateStr);
      labels.push(`${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`);
      revenueData.push(Math.round(daySales.reduce((sum, s) => sum + lineRevenue(s), 0)));
      ordersData.push(daySales.length);
    }
  } else if (filter === 'week') {
    for (let w = 7; w >= 0; w--) {
      const end = new Date(maxSaleDate);
      end.setDate(end.getDate() - w * 7);
      const start = new Date(end);
      start.setDate(start.getDate() - 6);
      const startStr = ymd(start);
      const endStr = ymd(end);
      const weekSales = sales.filter((s) => s.date >= startStr && s.date <= endStr);
      labels.push(`${start.getDate()} ${MONTH_NAMES[start.getMonth()]} - ${end.getDate()} ${MONTH_NAMES[end.getMonth()]}`);
      revenueData.push(Math.round(weekSales.reduce((sum, s) => sum + lineRevenue(s), 0)));
      ordersData.push(weekSales.length);
    }
  } else if (filter === 'month') {
    for (let m = 11; m >= 0; m--) {
      const d = new Date(maxSaleDate.getFullYear(), maxSaleDate.getMonth() - m, 1);
      const y = d.getFullYear();
      const mo = d.getMonth();
      const monthSales = sales.filter((s) => {
        const sd = parseYMD(s.date);
        return sd.getFullYear() === y && sd.getMonth() === mo;
      });
      labels.push(`${MONTH_NAMES[mo]} ${y}`);
      revenueData.push(Math.round(monthSales.reduce((sum, s) => sum + lineRevenue(s), 0)));
      ordersData.push(monthSales.length);
    }
  } else {
    return res.status(400).json({ error: 'filter must be day, week, or month' });
  }

  res.json({ filter, labels, revenue: revenueData, orders: ordersData });
});

app.get('/api/categories', (req, res) => {
  const byCategory = new Map();
  for (const s of sales) {
    const entry = byCategory.get(s.category) || { revenue: 0, discountWeighted: 0, quantity: 0 };
    entry.revenue += lineRevenue(s);
    entry.discountWeighted += s.discount_percent * s.quantity;
    entry.quantity += s.quantity;
    byCategory.set(s.category, entry);
  }
  const result = Array.from(byCategory.entries()).map(([category, v]) => ({
    category,
    revenue: Math.round(v.revenue * 100) / 100,
    avg_discount_percent: Math.round((v.discountWeighted / v.quantity) * 10) / 10,
  }));
  result.sort((a, b) => b.revenue - a.revenue);
  res.json(result);
});

app.get('/api/top-skus', (req, res) => {
  const bySku = new Map();
  for (const s of sales) {
    const entry = bySku.get(s.sku) || { revenue: 0 };
    entry.revenue += lineRevenue(s);
    bySku.set(s.sku, entry);
  }
  const result = Array.from(bySku.entries()).map(([sku, v]) => {
    const product = productBySku.get(sku) || {};
    return {
      sku,
      name: product.name || sku,
      category: product.category || 'Unknown',
      revenue: Math.round(v.revenue * 100) / 100,
    };
  });
  result.sort((a, b) => b.revenue - a.revenue);
  res.json(result.slice(0, 5));
});

app.get('/api/inventory', (req, res) => {
  const result = inventory.map((item) => {
    let status;
    if (item.quantity === 0) status = 'out-of-stock';
    else if (item.quantity < item.reorder_level) status = 'low';
    else status = 'healthy';
    return { ...item, status };
  });
  res.json(result);
});

app.get('/api/pincodes', (req, res) => {
  const byPincode = new Map();
  for (const s of sales) {
    const entry = byPincode.get(s.pincode) || { revenue: 0, city: cityForPincode(s.pincode) };
    entry.revenue += lineRevenue(s);
    byPincode.set(s.pincode, entry);
  }
  const mumbai = [];
  const delhi = [];
  for (const [pincode, v] of byPincode.entries()) {
    const row = { pincode, revenue: Math.round(v.revenue * 100) / 100 };
    if (v.city === 'Mumbai') mumbai.push(row);
    else if (v.city === 'Delhi') delhi.push(row);
  }
  mumbai.sort((a, b) => a.pincode - b.pincode);
  delhi.sort((a, b) => a.pincode - b.pincode);
  res.json({ mumbai, delhi });
});

// ---------- Dashboard HTML ----------
app.get('/', (req, res) => {
  res.send(DASHBOARD_HTML);
});

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Ecommerce Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>
<style>
  :root {
    --header-navy: #1a237e;
    --header-navy-light: #283593;
    --page-bg: #f4f5f9;
    --surface: #ffffff;
    --text-primary: #14142b;
    --text-secondary: #55566b;
    --text-muted: #8a8ba3;
    --border: rgba(20,20,43,0.08);
    --shadow: 0 1px 2px rgba(20,20,43,0.04), 0 4px 16px rgba(20,20,43,0.06);

    --series-1: #2a78d6; /* blue */
    --series-2: #1baf7a; /* aqua */
    --series-3: #eda100; /* yellow */
    --series-4: #008300; /* green */
    --series-5: #4a3aa7; /* violet */
    --series-6: #e34948; /* red */
    --series-7: #e87ba4; /* magenta */
    --series-8: #eb6834; /* orange */

    --status-good: #0ca30c;
    --status-warning: #d98300;
    --status-critical: #d03b3b;
  }

  * { box-sizing: border-box; }

  body {
    margin: 0;
    font-family: 'Inter', system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--page-bg);
    color: var(--text-primary);
  }

  header.app-header {
    background: linear-gradient(135deg, var(--header-navy), var(--header-navy-light));
    color: #ffffff;
    padding: 20px 32px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .logo-mark {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: rgba(255,255,255,0.14);
    border: 1px solid rgba(255,255,255,0.25);
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 16px;
    letter-spacing: 0.5px;
  }

  .brand-name {
    font-size: 13px;
    font-weight: 600;
    color: rgba(255,255,255,0.75);
    letter-spacing: 0.4px;
    text-transform: uppercase;
  }

  .header-right {
    text-align: right;
  }

  .header-right h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 0.2px;
  }

  .header-right .today-date {
    margin-top: 2px;
    font-size: 13px;
    color: rgba(255,255,255,0.72);
    font-weight: 500;
  }

  main {
    max-width: 1400px;
    margin: 0 auto;
    padding: 28px 24px 64px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }

  .kpi-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 18px;
  }

  .card {
    background: var(--surface);
    border-radius: 14px;
    box-shadow: var(--shadow);
    border: 1px solid var(--border);
    padding: 20px 22px;
  }

  .kpi-card .kpi-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }

  .kpi-card .kpi-value {
    margin-top: 8px;
    font-size: 30px;
    font-weight: 800;
    color: var(--text-primary);
    font-variant-numeric: proportional-nums;
  }

  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 16px;
  }

  .card-header h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  .toggle-group {
    display: inline-flex;
    background: var(--page-bg);
    border-radius: 8px;
    padding: 4px;
    gap: 2px;
  }

  .toggle-group button {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 6px 14px;
    border-radius: 6px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .toggle-group button.active {
    background: var(--header-navy);
    color: #ffffff;
  }

  .toggle-group button:not(.active):hover {
    background: rgba(20,20,43,0.06);
  }

  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 24px;
  }

  @media (max-width: 860px) {
    .grid-2 { grid-template-columns: 1fr; }
  }

  .chart-wrap {
    position: relative;
    height: 300px;
  }

  .chart-wrap.short {
    height: 260px;
  }

  .chart-wrap.tall {
    height: 380px;
  }

  table.inventory-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
  }

  table.inventory-table thead th {
    position: sticky;
    top: 0;
    background: var(--surface);
    text-align: left;
    padding: 10px 12px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
  }

  table.inventory-table td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    color: var(--text-primary);
  }

  table.inventory-table td.num {
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .table-scroll {
    max-height: 480px;
    overflow-y: auto;
    border-radius: 10px;
  }

  .status-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
    font-size: 13px;
  }

  .status-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .status-healthy .status-dot { background: var(--status-good); }
  .status-low .status-dot { background: var(--status-warning); }
  .status-out-of-stock .status-dot { background: var(--status-critical); }

  .refresh-note {
    text-align: center;
    font-size: 12px;
    color: var(--text-muted);
    padding-top: 4px;
  }

  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: rgba(20,20,43,0.18); border-radius: 8px; }
</style>
</head>
<body>

<header class="app-header">
  <div class="brand">
    <div class="logo-mark">ED</div>
    <div class="brand-name">Retail Analytics</div>
  </div>
  <div class="header-right">
    <h1>Ecommerce Dashboard</h1>
    <div class="today-date" id="today-date"></div>
  </div>
</header>

<main>

  <section class="kpi-row">
    <div class="card kpi-card">
      <div class="kpi-label">Total Revenue</div>
      <div class="kpi-value" id="kpi-revenue">--</div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Total Orders</div>
      <div class="kpi-value" id="kpi-orders">--</div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Avg Order Value</div>
      <div class="kpi-value" id="kpi-aov">--</div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Units Sold</div>
      <div class="kpi-value" id="kpi-units">--</div>
    </div>
  </section>

  <section class="card">
    <div class="card-header">
      <h2>Sales Trend</h2>
      <div class="toggle-group" id="trend-toggle">
        <button data-filter="day" class="active">Day</button>
        <button data-filter="week">Week</button>
        <button data-filter="month">Month</button>
      </div>
    </div>
    <div class="chart-wrap">
      <canvas id="salesTrendChart"></canvas>
    </div>
  </section>

  <section class="grid-2">
    <div class="card">
      <div class="card-header"><h2>Top 5 SKUs by Revenue</h2></div>
      <div class="chart-wrap">
        <canvas id="topSkuChart"></canvas>
      </div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Top 3 Categories by Revenue</h2></div>
      <div class="chart-wrap">
        <canvas id="topCategoryChart"></canvas>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="card-header"><h2>Discount by Category</h2></div>
    <div class="chart-wrap tall">
      <canvas id="discountChart"></canvas>
    </div>
  </section>

  <section class="card">
    <div class="card-header"><h2>Sales by Pincode — Mumbai vs Delhi</h2></div>
    <div class="chart-wrap">
      <canvas id="pincodeChart"></canvas>
    </div>
  </section>

  <section class="card">
    <div class="card-header"><h2>Inventory</h2></div>
    <div class="table-scroll">
      <table class="inventory-table">
        <thead>
          <tr>
            <th>SKU</th>
            <th>Name</th>
            <th>Category</th>
            <th style="text-align:right;">Quantity</th>
            <th style="text-align:right;">Reorder Level</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody id="inventory-body"></tbody>
      </table>
    </div>
  </section>

  <div class="refresh-note">Auto-refreshes every 60 seconds</div>

</main>

<script>
  Chart.defaults.font.family = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";
  Chart.defaults.color = '#55566b';
  Chart.defaults.plugins.tooltip.backgroundColor = '#14142b';
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  Chart.defaults.plugins.tooltip.titleFont = { weight: '600' };

  const SERIES = {
    s1: '#2a78d6', s2: '#1baf7a', s3: '#eda100', s4: '#008300',
    s5: '#4a3aa7', s6: '#e34948', s7: '#e87ba4', s8: '#eb6834',
  };

  const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
  const num = new Intl.NumberFormat('en-IN');

  function truncateLabel(str, maxLen) {
    return str.length > maxLen ? str.slice(0, maxLen - 1).trimEnd() + '…' : str;
  }

  document.getElementById('today-date').textContent = new Date().toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  let currentTrendFilter = 'day';
  let salesTrendChart, topSkuChart, topCategoryChart, discountChart, pincodeChart;

  async function fetchJSON(url) {
    const r = await fetch(url);
    return r.json();
  }

  function withAlpha(hex, alpha) {
    const v = hex.replace('#', '');
    const r = parseInt(v.substring(0, 2), 16);
    const g = parseInt(v.substring(2, 4), 16);
    const b = parseInt(v.substring(4, 6), 16);
    return \`rgba(\${r},\${g},\${b},\${alpha})\`;
  }

  async function loadSummary() {
    const d = await fetchJSON('/api/summary');
    document.getElementById('kpi-revenue').textContent = inr.format(d.total_revenue);
    document.getElementById('kpi-orders').textContent = num.format(d.total_orders);
    document.getElementById('kpi-aov').textContent = inr.format(d.average_order_value);
    document.getElementById('kpi-units').textContent = num.format(d.total_units_sold);
  }

  async function loadSalesTrend(filter) {
    const d = await fetchJSON('/api/sales?filter=' + filter);
    if (salesTrendChart) {
      salesTrendChart.data.labels = d.labels;
      salesTrendChart.data.datasets[0].data = d.revenue;
      salesTrendChart.update();
      return;
    }
    const ctx = document.getElementById('salesTrendChart');
    salesTrendChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: d.labels,
        datasets: [{
          label: 'Revenue',
          data: d.revenue,
          borderColor: SERIES.s1,
          backgroundColor: withAlpha(SERIES.s1, 0.1),
          borderWidth: 2,
          pointRadius: 4,
          pointBackgroundColor: SERIES.s1,
          pointBorderColor: '#ffffff',
          pointBorderWidth: 2,
          fill: true,
          tension: 0.3,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => 'Revenue: ' + inr.format(item.raw),
            },
          },
        },
        scales: {
          x: { grid: { display: false } },
          y: {
            grid: { color: '#e1e0d9' },
            ticks: { callback: (v) => inr.format(v) },
          },
        },
      },
    });
  }

  async function loadTopSkus() {
    const d = await fetchJSON('/api/top-skus');
    const ctx = document.getElementById('topSkuChart');
    topSkuChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: d.map((x) => truncateLabel(x.name, 24)),
        datasets: [{
          label: 'Revenue',
          data: d.map((x) => x.revenue),
          backgroundColor: SERIES.s1,
          borderRadius: 4,
          maxBarThickness: 24,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { left: 4 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => items[0].chart.fullData[items[0].dataIndex].name,
              label: (item) => [
                'Category: ' + item.chart.fullData[item.dataIndex].category,
                'Revenue: ' + inr.format(item.raw),
              ],
            },
          },
        },
        scales: {
          x: { grid: { color: '#e1e0d9' }, ticks: { callback: (v) => inr.format(v) } },
          y: { grid: { display: false }, ticks: { autoSkip: false } },
        },
      },
    });
    topSkuChart.fullData = d;
  }

  async function loadTopCategories() {
    const all = await fetchJSON('/api/categories');
    const top3 = all.slice(0, 3);
    const colors = [SERIES.s1, SERIES.s2, SERIES.s3];
    const ctx = document.getElementById('topCategoryChart');
    topCategoryChart = new Chart(ctx, {
      type: 'pie',
      data: {
        labels: top3.map((x) => x.category),
        datasets: [{
          data: top3.map((x) => x.revenue),
          backgroundColor: colors,
          borderColor: '#ffffff',
          borderWidth: 2,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { padding: 16, usePointStyle: true } },
          tooltip: {
            callbacks: {
              label: (item) => item.label + ': ' + inr.format(item.raw),
            },
          },
        },
      },
    });
    return all;
  }

  function renderDiscountChart(all) {
    const sorted = [...all].sort((a, b) => b.avg_discount_percent - a.avg_discount_percent);
    const ctx = document.getElementById('discountChart');
    discountChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: sorted.map((x) => truncateLabel(x.category, 24)),
        datasets: [{
          label: 'Avg Discount %',
          data: sorted.map((x) => x.avg_discount_percent),
          backgroundColor: SERIES.s8,
          borderRadius: 4,
          maxBarThickness: 22,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { left: 4 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => items[0].chart.fullData[items[0].dataIndex].category,
              label: (item) => 'Avg discount: ' + item.raw + '%',
            },
          },
        },
        scales: {
          x: { grid: { color: '#e1e0d9' }, ticks: { callback: (v) => v + '%' } },
          y: { grid: { display: false }, ticks: { autoSkip: false } },
        },
      },
    });
    discountChart.fullData = sorted;
  }

  async function loadPincodes() {
    const d = await fetchJSON('/api/pincodes');
    const labels = d.mumbai.map((_, i) => 'Area ' + (i + 1));
    const ctx = document.getElementById('pincodeChart');
    pincodeChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Mumbai',
            data: d.mumbai.map((x) => x.revenue),
            backgroundColor: SERIES.s1,
            borderRadius: 4,
            maxBarThickness: 20,
          },
          {
            label: 'Delhi',
            data: d.delhi.map((x) => x.revenue),
            backgroundColor: SERIES.s2,
            borderRadius: 4,
            maxBarThickness: 20,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { usePointStyle: true, padding: 16 } },
          tooltip: {
            callbacks: {
              afterTitle: (items) => {
                const i = items[0].dataIndex;
                const isMumbai = items[0].datasetIndex === 0;
                const pin = isMumbai ? d.mumbai[i].pincode : d.delhi[i].pincode;
                return 'Pincode: ' + pin;
              },
              label: (item) => item.dataset.label + ': ' + inr.format(item.raw),
            },
          },
        },
        scales: {
          x: { grid: { display: false } },
          y: { grid: { color: '#e1e0d9' }, ticks: { callback: (v) => inr.format(v) } },
        },
      },
    });
  }

  function updateBarData(chart, newData) {
    newData.forEach((v, i) => { chart.data.datasets[0].data[i] = v; });
    chart.update();
  }

  async function refreshDynamicCharts() {
    const all = await fetchJSON('/api/categories');
    const top3 = all.slice(0, 3);
    if (topCategoryChart) {
      topCategoryChart.data.labels = top3.map((x) => x.category);
      topCategoryChart.data.datasets[0].data = top3.map((x) => x.revenue);
      topCategoryChart.update();
    }
    if (discountChart) {
      const sorted = [...all].sort((a, b) => b.avg_discount_percent - a.avg_discount_percent);
      discountChart.data.labels = sorted.map((x) => truncateLabel(x.category, 24));
      discountChart.data.datasets[0].data = sorted.map((x) => x.avg_discount_percent);
      discountChart.fullData = sorted;
      discountChart.update();
    }

    const skus = await fetchJSON('/api/top-skus');
    if (topSkuChart) {
      topSkuChart.data.labels = skus.map((x) => truncateLabel(x.name, 24));
      topSkuChart.data.datasets[0].data = skus.map((x) => x.revenue);
      topSkuChart.fullData = skus;
      topSkuChart.update();
    }

    const pin = await fetchJSON('/api/pincodes');
    if (pincodeChart) {
      pincodeChart.data.datasets[0].data = pin.mumbai.map((x) => x.revenue);
      pincodeChart.data.datasets[1].data = pin.delhi.map((x) => x.revenue);
      pincodeChart.update();
    }
  }

  async function loadInventory() {
    const d = await fetchJSON('/api/inventory');
    const statusLabel = { healthy: 'Healthy', low: 'Low Stock', 'out-of-stock': 'Out of Stock' };
    const tbody = document.getElementById('inventory-body');
    tbody.innerHTML = '';
    for (const item of d) {
      const tr = document.createElement('tr');

      const cells = [item.sku, item.name, item.category];
      cells.forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });

      const qtyTd = document.createElement('td');
      qtyTd.className = 'num';
      qtyTd.textContent = num.format(item.quantity);
      tr.appendChild(qtyTd);

      const reorderTd = document.createElement('td');
      reorderTd.className = 'num';
      reorderTd.textContent = num.format(item.reorder_level);
      tr.appendChild(reorderTd);

      const statusTd = document.createElement('td');
      const chip = document.createElement('span');
      chip.className = 'status-chip status-' + item.status;
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      const label = document.createElement('span');
      label.textContent = statusLabel[item.status];
      chip.appendChild(dot);
      chip.appendChild(label);
      statusTd.appendChild(chip);
      tr.appendChild(statusTd);

      tbody.appendChild(tr);
    }
  }

  document.getElementById('trend-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-filter]');
    if (!btn) return;
    document.querySelectorAll('#trend-toggle button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentTrendFilter = btn.dataset.filter;
    loadSalesTrend(currentTrendFilter);
  });

  async function initialLoad() {
    await loadSummary();
    await loadSalesTrend(currentTrendFilter);
    await loadTopSkus();
    const categories = await loadTopCategories();
    renderDiscountChart(categories);
    await loadPincodes();
    await loadInventory();
  }

  async function autoRefresh() {
    await loadSummary();
    await loadSalesTrend(currentTrendFilter);
    await refreshDynamicCharts();
    await loadInventory();
  }

  initialLoad();
  setInterval(autoRefresh, 60000);
</script>

</body>
</html>`;

app.listen(PORT, () => {
  console.log(`Ecommerce dashboard running at http://localhost:${PORT}`);
});

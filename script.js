/**
 * T-Tracker — Trading Journal & Analytics Platform
 * Vanilla JS + LocalStorage + Chart.js
 */

(function () {
  'use strict';

  // ─── State ───────────────────────────────────────────────
  const STORAGE_KEY = 'ttracker_data_v1';
  let state = {
    accounts: [],
    trades: [],
    goals: [],
    reviews: [],
    riskSettings: { riskPerTrade: 1, dailyLossLimit: 0, maxDrawdownLimit: 10 },
    settings: {
      theme: 'dark',
      currency: 'USD',
      dateFormat: 'YYYY-MM-DD',
      defaultMarket: 'Stocks'
    },
    activeAccountId: null
  };

  let charts = {};
  let historyPage = 1;
  const HISTORY_PER_PAGE = 15;
  let historySort = { key: 'date', dir: 'desc' };
  let calendarDate = new Date();
  let confirmCallback = null;
  let editingTradeId = null;

  // ─── Utils ───────────────────────────────────────────────
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function fmt(n, decimals = 2) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function fmtCurrency(n) {
    const cur = state.settings.currency || 'USD';
    if (n == null || isNaN(n)) return '—';
    const sign = n < 0 ? '-' : '';
    return sign + cur + ' ' + fmt(Math.abs(n));
  }

  function fmtDate(d) {
    if (!d) return '—';
    const dt = typeof d === 'string' ? new Date(d + 'T00:00:00') : d;
    if (isNaN(dt)) return d;
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    const f = state.settings.dateFormat || 'YYYY-MM-DD';
    if (f === 'MM/DD/YYYY') return `${m}/${day}/${y}`;
    if (f === 'DD/MM/YYYY') return `${day}/${m}/${y}`;
    return `${y}-${m}-${day}`;
  }

  function todayStr() {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    document.getElementById('toastContainer').appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.3s';
      setTimeout(() => el.remove(), 300);
    }, 3000);
  }

  function openModal(id) {
    document.getElementById(id).classList.add('open');
  }

  function closeModal(id) {
    document.getElementById(id).classList.remove('open');
  }

  function confirm(title, message, cb) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    confirmCallback = cb;
    openModal('confirmModal');
  }

  // ─── Persistence ─────────────────────────────────────────
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      toast('Failed to save data', 'error');
    }
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        state = { ...state, ...parsed };
      }
    } catch (e) {
      console.warn('Load failed', e);
    }
    if (!state.accounts.length) {
      const def = {
        id: uid(),
        name: 'Main Account',
        broker: '',
        market: 'Mixed',
        startingBalance: 10000,
        currency: 'USD',
        created: todayStr()
      };
      state.accounts.push(def);
      state.activeAccountId = def.id;
      save();
    }
    if (!state.activeAccountId) {
      state.activeAccountId = state.accounts[0].id;
    }
  }

  // ─── Calculations ────────────────────────────────────────
  function calcPnL(trade) {
    const entry = Number(trade.entryPrice) || 0;
    const exit = Number(trade.exitPrice) || 0;
    const size = Number(trade.positionSize) || 0;
    const fees = (Number(trade.fees) || 0) + (Number(trade.slippage) || 0);
    let gross = 0;
    if (trade.direction === 'Long') {
      gross = (exit - entry) * size;
    } else {
      gross = (entry - exit) * size;
    }
    const net = gross - fees;
    return { gross, net, fees };
  }

  function calcRR(trade) {
    const entry = Number(trade.entryPrice);
    const stop = Number(trade.stopLoss);
    const tp = Number(trade.takeProfit);
    if (!entry || !stop || !tp) return null;
    const risk = Math.abs(entry - stop);
    const reward = Math.abs(tp - entry);
    if (risk === 0) return null;
    return reward / risk;
  }

  function getActiveTrades() {
    return state.trades.filter(t => t.accountId === state.activeAccountId);
  }

  function getAccountBalance(accountId) {
    const acc = state.accounts.find(a => a.id === accountId);
    if (!acc) return 0;
    const trades = state.trades.filter(t => t.accountId === accountId);
    const net = trades.reduce((s, t) => s + calcPnL(t).net, 0);
    return (Number(acc.startingBalance) || 0) + net;
  }

  function computeStats(trades) {
    const empty = {
      totalTrades: 0, wins: 0, losses: 0, be: 0,
      winRate: 0, profitFactor: 0, avgWin: 0, avgLoss: 0,
      netPnL: 0, totalWin: 0, totalLoss: 0,
      avgRR: 0, bestTrade: 0, worstTrade: 0,
      tradingDays: 0, expectancy: 0, maxDrawdown: 0,
      longestWinStreak: 0, longestLossStreak: 0,
      avgDaily: 0, avgMonthly: 0
    };
    if (!trades.length) return empty;

    let wins = 0, losses = 0, be = 0;
    let totalWin = 0, totalLoss = 0;
    let best = -Infinity, worst = Infinity;
    let rrSum = 0, rrCount = 0;
    const dayMap = {};
    const monthMap = {};
    let equity = 0;
    let peak = 0;
    let maxDD = 0;
    let winStreak = 0, lossStreak = 0, maxWS = 0, maxLS = 0;

    const sorted = [...trades].sort((a, b) => a.date.localeCompare(b.date));

    sorted.forEach(t => {
      const { net } = calcPnL(t);
      equity += net;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDD) maxDD = dd;

      if (t.result === 'Win') {
        wins++;
        totalWin += net;
        winStreak++;
        lossStreak = 0;
        if (winStreak > maxWS) maxWS = winStreak;
      } else if (t.result === 'Loss') {
        losses++;
        totalLoss += Math.abs(net);
        lossStreak++;
        winStreak = 0;
        if (lossStreak > maxLS) maxLS = lossStreak;
      } else {
        be++;
        winStreak = 0;
        lossStreak = 0;
      }
      if (net > best) best = net;
      if (net < worst) worst = net;

      const rr = t.rrRatio != null ? Number(t.rrRatio) : calcRR(t);
      if (rr != null && !isNaN(rr)) {
        rrSum += rr;
        rrCount++;
      }

      dayMap[t.date] = (dayMap[t.date] || 0) + net;
      const m = t.date.slice(0, 7);
      monthMap[m] = (monthMap[m] || 0) + net;
    });

    const total = trades.length;
    const winRate = total ? (wins / total) * 100 : 0;
    const pf = totalLoss > 0 ? totalWin / totalLoss : (totalWin > 0 ? Infinity : 0);
    const avgWin = wins ? totalWin / wins : 0;
    const avgLoss = losses ? totalLoss / losses : 0;
    const netPnL = totalWin - totalLoss + (be ? sorted.filter(t => t.result === 'Breakeven').reduce((s, t) => s + calcPnL(t).net, 0) : 0);
    // Recalculate net properly
    const realNet = sorted.reduce((s, t) => s + calcPnL(t).net, 0);
    const avgRR = rrCount ? rrSum / rrCount : 0;
    const expectancy = total ? realNet / total : 0;
    const days = Object.keys(dayMap).length;
    const months = Object.keys(monthMap).length;
    const avgDaily = days ? realNet / days : 0;
    const avgMonthly = months ? realNet / months : 0;

    return {
      totalTrades: total,
      wins, losses, be,
      winRate,
      profitFactor: pf === Infinity ? '∞' : pf,
      avgWin, avgLoss,
      netPnL: realNet,
      totalWin, totalLoss,
      avgRR,
      bestTrade: best === -Infinity ? 0 : best,
      worstTrade: worst === Infinity ? 0 : worst,
      tradingDays: days,
      expectancy,
      maxDrawdown: maxDD,
      longestWinStreak: maxWS,
      longestLossStreak: maxLS,
      avgDaily, avgMonthly,
      dayMap, monthMap
    };
  }

  // ─── Navigation ──────────────────────────────────────────
  function navigate(page) {
    document.querySelectorAll('.nav-item').forEach(el => {
      el.classList.toggle('active', el.dataset.page === page);
    });
    document.querySelectorAll('.page').forEach(el => {
      el.classList.toggle('active', el.id === `page-${page}`);
    });
    const titles = {
      dashboard: 'Dashboard',
      journal: 'Trade Journal',
      history: 'Trade History',
      analytics: 'Analytics',
      calendar: 'Trading Calendar',
      accounts: 'Accounts',
      risk: 'Risk Management',
      goals: 'Trading Goals',
      review: 'Trading Review',
      settings: 'Settings'
    };
    document.getElementById('pageTitle').textContent = titles[page] || page;
    document.getElementById('sidebar').classList.remove('open');

    if (page === 'dashboard') renderDashboard();
    else if (page === 'journal') resetTradeForm();
    else if (page === 'history') renderHistory();
    else if (page === 'analytics') renderAnalytics();
    else if (page === 'calendar') renderCalendar();
    else if (page === 'accounts') renderAccounts();
    else if (page === 'risk') renderRisk();
    else if (page === 'goals') renderGoals();
    else if (page === 'review') renderReviews();
    else if (page === 'settings') loadSettingsForm();
  }

  // ─── Account Switcher ────────────────────────────────────
  function renderAccountSwitcher() {
    const sel = document.getElementById('activeAccount');
    sel.innerHTML = state.accounts.map(a =>
      `<option value="${a.id}" ${a.id === state.activeAccountId ? 'selected' : ''}>${a.name}</option>`
    ).join('');
  }

  // ─── Dashboard ───────────────────────────────────────────
  function renderDashboard() {
    const trades = getActiveTrades();
    const stats = computeStats(trades);
    const acc = state.accounts.find(a => a.id === state.activeAccountId);
    const balance = getAccountBalance(state.activeAccountId);
    const startBal = acc ? Number(acc.startingBalance) || 0 : 0;
    const retPct = startBal ? ((balance - startBal) / startBal) * 100 : 0;

    const cards = [
      { label: 'Net P&L', value: fmtCurrency(stats.netPnL), cls: stats.netPnL >= 0 ? 'profit' : 'loss' },
      { label: 'Total Trades', value: stats.totalTrades, cls: 'neutral' },
      { label: 'Winning Trades', value: stats.wins, cls: 'profit' },
      { label: 'Losing Trades', value: stats.losses, cls: 'loss' },
      { label: 'Win Rate', value: fmt(stats.winRate, 1) + '%', cls: 'neutral' },
      { label: 'Profit Factor', value: typeof stats.profitFactor === 'string' ? stats.profitFactor : fmt(stats.profitFactor), cls: 'neutral' },
      { label: 'Average Win', value: fmtCurrency(stats.avgWin), cls: 'profit' },
      { label: 'Average Loss', value: fmtCurrency(stats.avgLoss), cls: 'loss' },
      { label: 'Trading Days', value: stats.tradingDays, cls: 'neutral' },
      { label: 'Avg R:R', value: fmt(stats.avgRR), cls: 'neutral' },
      { label: 'Best Trade', value: fmtCurrency(stats.bestTrade), cls: 'profit' },
      { label: 'Worst Trade', value: fmtCurrency(stats.worstTrade), cls: 'loss' },
      { label: 'Account Balance', value: fmtCurrency(balance), cls: 'neutral' },
      { label: 'Total Return', value: fmt(retPct, 1) + '%', cls: retPct >= 0 ? 'profit' : 'loss' }
    ];

    document.getElementById('dashboardStats').innerHTML = cards.map(c =>
      `<div class="stat-card"><div class="stat-label">${c.label}</div><div class="stat-value ${c.cls}">${c.value}</div></div>`
    ).join('');

    renderDashboardCharts(trades, stats);
  }

  function destroyChart(key) {
    if (charts[key]) {
      charts[key].destroy();
      delete charts[key];
    }
  }

  function chartDefaults() {
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    return {
      color: isDark ? '#8b949e' : '#656d76',
      grid: isDark ? 'rgba(48,54,61,0.6)' : 'rgba(208,215,222,0.6)',
      font: { family: 'Inter, system-ui, sans-serif', size: 11 }
    };
  }

  function renderDashboardCharts(trades, stats) {
    const d = chartDefaults();
    const sorted = [...trades].sort((a, b) => a.date.localeCompare(b.date));

    // Equity curve
    destroyChart('equity');
    let eq = 0;
    const eqLabels = [];
    const eqData = [];
    sorted.forEach(t => {
      eq += calcPnL(t).net;
      eqLabels.push(t.date);
      eqData.push(eq);
    });
    if (!eqLabels.length) { eqLabels.push('—'); eqData.push(0); }
    charts.equity = new Chart(document.getElementById('equityChart'), {
      type: 'line',
      data: {
        labels: eqLabels,
        datasets: [{
          label: 'Equity',
          data: eqData,
          borderColor: '#3fb950',
          backgroundColor: 'rgba(63,185,80,0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: eqLabels.length > 40 ? 0 : 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color, maxTicksLimit: 8 }, grid: { color: d.grid } },
          y: { ticks: { color: d.color }, grid: { color: d.grid } }
        }
      }
    });

    // Daily P&L
    destroyChart('daily');
    const days = Object.keys(stats.dayMap || {}).sort();
    const dayVals = days.map(k => stats.dayMap[k]);
    charts.daily = new Chart(document.getElementById('dailyPnlChart'), {
      type: 'bar',
      data: {
        labels: days.length ? days : ['—'],
        datasets: [{
          label: 'Daily P&L',
          data: days.length ? dayVals : [0],
          backgroundColor: (days.length ? dayVals : [0]).map(v => v >= 0 ? 'rgba(63,185,80,0.7)' : 'rgba(248,81,73,0.7)')
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color, maxTicksLimit: 10 }, grid: { display: false } },
          y: { ticks: { color: d.color }, grid: { color: d.grid } }
        }
      }
    });

    // Monthly P&L
    destroyChart('monthly');
    const months = Object.keys(stats.monthMap || {}).sort();
    const monthVals = months.map(k => stats.monthMap[k]);
    charts.monthly = new Chart(document.getElementById('monthlyPnlChart'), {
      type: 'bar',
      data: {
        labels: months.length ? months : ['—'],
        datasets: [{
          label: 'Monthly P&L',
          data: months.length ? monthVals : [0],
          backgroundColor: (months.length ? monthVals : [0]).map(v => v >= 0 ? 'rgba(88,166,255,0.7)' : 'rgba(248,81,73,0.7)')
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color }, grid: { display: false } },
          y: { ticks: { color: d.color }, grid: { color: d.grid } }
        }
      }
    });

    // Win vs Loss
    destroyChart('winloss');
    charts.winloss = new Chart(document.getElementById('winLossChart'), {
      type: 'doughnut',
      data: {
        labels: ['Wins', 'Losses', 'Break-even'],
        datasets: [{
          data: [stats.wins || 0, stats.losses || 0, stats.be || 0],
          backgroundColor: ['#3fb950', '#f85149', '#6e7681'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: d.color, boxWidth: 12 } }
        }
      }
    });

    // By Market
    destroyChart('market');
    const marketMap = {};
    trades.forEach(t => {
      marketMap[t.marketType] = (marketMap[t.marketType] || 0) + calcPnL(t).net;
    });
    const mKeys = Object.keys(marketMap);
    charts.market = new Chart(document.getElementById('marketChart'), {
      type: 'doughnut',
      data: {
        labels: mKeys.length ? mKeys : ['No data'],
        datasets: [{
          data: mKeys.length ? mKeys.map(k => marketMap[k]) : [1],
          backgroundColor: ['#3fb950', '#58a6ff', '#d2a8ff', '#f0883e'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { color: d.color, boxWidth: 12 } }
        }
      }
    });

    // By Strategy
    destroyChart('strategy');
    const stratMap = {};
    trades.forEach(t => {
      const s = t.strategy || 'Unspecified';
      stratMap[s] = (stratMap[s] || 0) + calcPnL(t).net;
    });
    const sKeys = Object.keys(stratMap);
    charts.strategy = new Chart(document.getElementById('strategyChart'), {
      type: 'bar',
      data: {
        labels: sKeys.length ? sKeys : ['No data'],
        datasets: [{
          data: sKeys.length ? sKeys.map(k => stratMap[k]) : [0],
          backgroundColor: (sKeys.length ? sKeys.map(k => stratMap[k]) : [0]).map(v => v >= 0 ? 'rgba(63,185,80,0.7)' : 'rgba(248,81,73,0.7)')
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color }, grid: { color: d.grid } },
          y: { ticks: { color: d.color }, grid: { display: false } }
        }
      }
    });
  }

  // ─── Trade Form ──────────────────────────────────────────
  function resetTradeForm() {
    document.getElementById('tradeForm').reset();
    document.getElementById('tradeId').value = '';
    document.getElementById('tradeDate').value = todayStr();
    document.getElementById('marketType').value = state.settings.defaultMarket || 'Stocks';
    document.getElementById('fees').value = '0';
    document.getElementById('slippage').value = '0';
    document.getElementById('tradeFormMode').textContent = 'Create';
    document.getElementById('pnlPreview').textContent = '—';
    document.getElementById('pnlPreview').className = 'pnl-preview';
    document.getElementById('rrRatio').value = '';
    editingTradeId = null;
  }

  function fillTradeForm(trade) {
    document.getElementById('tradeId').value = trade.id;
    document.getElementById('tradeDate').value = trade.date;
    document.getElementById('tradingSession').value = trade.session || 'London';
    document.getElementById('marketType').value = trade.marketType;
    document.getElementById('asset').value = trade.asset;
    document.getElementById('direction').value = trade.direction;
    document.getElementById('entryPrice').value = trade.entryPrice;
    document.getElementById('exitPrice').value = trade.exitPrice;
    document.getElementById('positionSize').value = trade.positionSize;
    document.getElementById('stopLoss').value = trade.stopLoss || '';
    document.getElementById('takeProfit').value = trade.takeProfit || '';
    document.getElementById('riskAmount').value = trade.riskAmount || '';
    document.getElementById('rrRatio').value = trade.rrRatio != null ? trade.rrRatio : '';
    document.getElementById('strategy').value = trade.strategy || '';
    document.getElementById('setup').value = trade.setup || '';
    document.getElementById('result').value = trade.result;
    document.getElementById('fees').value = trade.fees || 0;
    document.getElementById('slippage').value = trade.slippage || 0;
    document.getElementById('emotionalState').value = trade.emotionalState || '';
    document.getElementById('entryReason').value = trade.entryReason || '';
    document.getElementById('exitReason').value = trade.exitReason || '';
    document.getElementById('mistakes').value = trade.mistakes || '';
    document.getElementById('lessons').value = trade.lessons || '';
    document.getElementById('notes').value = trade.notes || '';
    document.getElementById('screenshot').value = trade.screenshot || '';
    document.getElementById('tradeFormMode').textContent = 'Edit';
    editingTradeId = trade.id;
    updatePnLPreview();
  }

  function getFormTrade() {
    return {
      id: document.getElementById('tradeId').value || uid(),
      accountId: state.activeAccountId,
      date: document.getElementById('tradeDate').value,
      session: document.getElementById('tradingSession').value,
      marketType: document.getElementById('marketType').value,
      asset: document.getElementById('asset').value.trim(),
      direction: document.getElementById('direction').value,
      entryPrice: Number(document.getElementById('entryPrice').value),
      exitPrice: Number(document.getElementById('exitPrice').value),
      positionSize: Number(document.getElementById('positionSize').value),
      stopLoss: document.getElementById('stopLoss').value ? Number(document.getElementById('stopLoss').value) : null,
      takeProfit: document.getElementById('takeProfit').value ? Number(document.getElementById('takeProfit').value) : null,
      riskAmount: document.getElementById('riskAmount').value ? Number(document.getElementById('riskAmount').value) : null,
      rrRatio: document.getElementById('rrRatio').value ? Number(document.getElementById('rrRatio').value) : null,
      strategy: document.getElementById('strategy').value.trim(),
      setup: document.getElementById('setup').value.trim(),
      result: document.getElementById('result').value,
      fees: Number(document.getElementById('fees').value) || 0,
      slippage: Number(document.getElementById('slippage').value) || 0,
      emotionalState: document.getElementById('emotionalState').value,
      entryReason: document.getElementById('entryReason').value.trim(),
      exitReason: document.getElementById('exitReason').value.trim(),
      mistakes: document.getElementById('mistakes').value.trim(),
      lessons: document.getElementById('lessons').value.trim(),
      notes: document.getElementById('notes').value.trim(),
      screenshot: document.getElementById('screenshot').value.trim()
    };
  }

  function updatePnLPreview() {
    const t = getFormTrade();
    if (!t.entryPrice || !t.exitPrice || !t.positionSize) {
      document.getElementById('pnlPreview').textContent = '—';
      document.getElementById('pnlPreview').className = 'pnl-preview';
      return;
    }
    const { net } = calcPnL(t);
    const el = document.getElementById('pnlPreview');
    el.textContent = fmtCurrency(net);
    el.className = 'pnl-preview ' + (net >= 0 ? 'profit' : 'loss');

    const rr = calcRR(t);
    document.getElementById('rrRatio').value = rr != null ? rr.toFixed(2) : '';
  }

  function saveTrade(e) {
    e.preventDefault();
    const trade = getFormTrade();
    if (!trade.asset || !trade.date) {
      toast('Please fill required fields', 'error');
      return;
    }
    const rr = calcRR(trade);
    if (rr != null) trade.rrRatio = Number(rr.toFixed(2));

    const idx = state.trades.findIndex(t => t.id === trade.id);
    if (idx >= 0) {
      state.trades[idx] = trade;
      toast('Trade updated', 'success');
    } else {
      state.trades.push(trade);
      toast('Trade saved', 'success');
    }
    save();
    resetTradeForm();
    navigate('history');
  }

  // ─── History ─────────────────────────────────────────────
  function getFilteredTrades() {
    let list = getActiveTrades();
    const search = (document.getElementById('searchAsset').value || '').toLowerCase();
    const from = document.getElementById('filterDateFrom').value;
    const to = document.getElementById('filterDateTo').value;
    const market = document.getElementById('filterMarket').value;
    const result = document.getElementById('filterResult').value;
    const strategy = document.getElementById('filterStrategy').value;

    if (search) list = list.filter(t => t.asset.toLowerCase().includes(search));
    if (from) list = list.filter(t => t.date >= from);
    if (to) list = list.filter(t => t.date <= to);
    if (market) list = list.filter(t => t.marketType === market);
    if (result) list = list.filter(t => t.result === result);
    if (strategy) list = list.filter(t => (t.strategy || '') === strategy);

    const { key, dir } = historySort;
    list.sort((a, b) => {
      let va, vb;
      if (key === 'gross' || key === 'net' || key === 'fees') {
        const pa = calcPnL(a);
        const pb = calcPnL(b);
        va = pa[key === 'gross' ? 'gross' : key === 'net' ? 'net' : 'fees'];
        vb = pb[key === 'gross' ? 'gross' : key === 'net' ? 'net' : 'fees'];
      } else if (key === 'entry') { va = a.entryPrice; vb = b.entryPrice; }
      else if (key === 'exit') { va = a.exitPrice; vb = b.exitPrice; }
      else if (key === 'size') { va = a.positionSize; vb = b.positionSize; }
      else if (key === 'rr') { va = a.rrRatio || 0; vb = b.rrRatio || 0; }
      else if (key === 'market') { va = a.marketType; vb = b.marketType; }
      else if (key === 'asset') { va = a.asset; vb = b.asset; }
      else if (key === 'direction') { va = a.direction; vb = b.direction; }
      else if (key === 'result') { va = a.result; vb = b.result; }
      else if (key === 'strategy') { va = a.strategy || ''; vb = b.strategy || ''; }
      else if (key === 'id') { va = a.id; vb = b.id; }
      else { va = a.date; vb = b.date; }
      if (va < vb) return dir === 'asc' ? -1 : 1;
      if (va > vb) return dir === 'asc' ? 1 : -1;
      return 0;
    });
    return list;
  }

  function renderHistory() {
    // Strategy filter options
    const strategies = [...new Set(getActiveTrades().map(t => t.strategy).filter(Boolean))];
    const stratSel = document.getElementById('filterStrategy');
    const cur = stratSel.value;
    stratSel.innerHTML = '<option value="">All Strategies</option>' +
      strategies.map(s => `<option value="${s}">${s}</option>`).join('');
    stratSel.value = cur;

    const list = getFilteredTrades();
    const totalPages = Math.max(1, Math.ceil(list.length / HISTORY_PER_PAGE));
    if (historyPage > totalPages) historyPage = totalPages;
    const start = (historyPage - 1) * HISTORY_PER_PAGE;
    const page = list.slice(start, start + HISTORY_PER_PAGE);

    const tbody = document.getElementById('historyBody');
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="15"><div class="empty-state"><p>No trades found. Add your first trade from the Trade Journal.</p></div></td></tr>`;
    } else {
      tbody.innerHTML = page.map(t => {
        const { gross, net, fees } = calcPnL(t);
        const shortId = t.id.slice(-6).toUpperCase();
        return `<tr>
          <td>${shortId}</td>
          <td>${fmtDate(t.date)}</td>
          <td>${t.marketType}</td>
          <td>${t.asset}</td>
          <td>${t.direction}</td>
          <td>${fmt(t.entryPrice, 4)}</td>
          <td>${fmt(t.exitPrice, 4)}</td>
          <td>${fmt(t.positionSize, 4)}</td>
          <td class="${gross >= 0 ? 'profit' : 'loss'}">${fmt(gross)}</td>
          <td>${fmt(fees)}</td>
          <td class="${net >= 0 ? 'profit' : 'loss'}">${fmt(net)}</td>
          <td>${t.rrRatio != null ? fmt(t.rrRatio) : '—'}</td>
          <td><span class="result-badge ${t.result.toLowerCase()}">${t.result}</span></td>
          <td>${t.strategy || '—'}</td>
          <td class="table-actions">
            <button class="btn-icon" data-view="${t.id}" title="View"><i data-lucide="eye"></i></button>
            <button class="btn-icon" data-edit="${t.id}" title="Edit"><i data-lucide="pencil"></i></button>
            <button class="btn-icon" data-del="${t.id}" title="Delete"><i data-lucide="trash-2"></i></button>
          </td>
        </tr>`;
      }).join('');
    }

    // Pagination
    const pag = document.getElementById('historyPagination');
    if (totalPages <= 1) {
      pag.innerHTML = list.length ? `<span style="color:var(--text-muted);font-size:0.85rem">${list.length} trade(s)</span>` : '';
    } else {
      let html = `<button ${historyPage <= 1 ? 'disabled' : ''} data-page="${historyPage - 1}">Prev</button>`;
      for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || Math.abs(i - historyPage) <= 1) {
          html += `<button class="${i === historyPage ? 'active' : ''}" data-page="${i}">${i}</button>`;
        } else if (Math.abs(i - historyPage) === 2) {
          html += `<span style="color:var(--text-muted)">…</span>`;
        }
      }
      html += `<button ${historyPage >= totalPages ? 'disabled' : ''} data-page="${historyPage + 1}">Next</button>`;
      pag.innerHTML = html;
    }
    lucide.createIcons();
  }

  function showTradeDetail(id) {
    const t = state.trades.find(x => x.id === id);
    if (!t) return;
    const { gross, net, fees } = calcPnL(t);
    document.getElementById('tradeModalBody').innerHTML = `
      <div class="detail-grid">
        <div class="detail-item"><label>Date</label><span>${fmtDate(t.date)}</span></div>
        <div class="detail-item"><label>Session</label><span>${t.session || '—'}</span></div>
        <div class="detail-item"><label>Market</label><span>${t.marketType}</span></div>
        <div class="detail-item"><label>Asset</label><span>${t.asset}</span></div>
        <div class="detail-item"><label>Direction</label><span>${t.direction}</span></div>
        <div class="detail-item"><label>Result</label><span class="result-badge ${t.result.toLowerCase()}">${t.result}</span></div>
        <div class="detail-item"><label>Entry</label><span>${fmt(t.entryPrice, 4)}</span></div>
        <div class="detail-item"><label>Exit</label><span>${fmt(t.exitPrice, 4)}</span></div>
        <div class="detail-item"><label>Size</label><span>${fmt(t.positionSize, 4)}</span></div>
        <div class="detail-item"><label>Stop Loss</label><span>${t.stopLoss != null ? fmt(t.stopLoss, 4) : '—'}</span></div>
        <div class="detail-item"><label>Take Profit</label><span>${t.takeProfit != null ? fmt(t.takeProfit, 4) : '—'}</span></div>
        <div class="detail-item"><label>R:R</label><span>${t.rrRatio != null ? fmt(t.rrRatio) : '—'}</span></div>
        <div class="detail-item"><label>Gross P&L</label><span class="${gross >= 0 ? 'profit' : 'loss'}">${fmtCurrency(gross)}</span></div>
        <div class="detail-item"><label>Fees</label><span>${fmtCurrency(fees)}</span></div>
        <div class="detail-item"><label>Net P&L</label><span class="${net >= 0 ? 'profit' : 'loss'}">${fmtCurrency(net)}</span></div>
        <div class="detail-item"><label>Strategy</label><span>${t.strategy || '—'}</span></div>
        <div class="detail-item"><label>Setup</label><span>${t.setup || '—'}</span></div>
        <div class="detail-item"><label>Emotion</label><span>${t.emotionalState || '—'}</span></div>
        <div class="detail-item full"><label>Entry Reason</label><span>${t.entryReason || '—'}</span></div>
        <div class="detail-item full"><label>Exit Reason</label><span>${t.exitReason || '—'}</span></div>
        <div class="detail-item full"><label>Mistakes</label><span>${t.mistakes || '—'}</span></div>
        <div class="detail-item full"><label>Lessons</label><span>${t.lessons || '—'}</span></div>
        <div class="detail-item full"><label>Notes</label><span>${t.notes || '—'}</span></div>
        ${t.screenshot ? `<div class="detail-item full"><label>Screenshot</label><span><a href="${t.screenshot}" target="_blank" rel="noopener">Open link</a></span></div>` : ''}
      </div>`;
    document.getElementById('editFromModal').dataset.id = id;
    document.getElementById('deleteFromModal').dataset.id = id;
    openModal('tradeModal');
  }

  function deleteTrade(id) {
    confirm('Delete Trade', 'Are you sure you want to delete this trade? This cannot be undone.', () => {
      state.trades = state.trades.filter(t => t.id !== id);
      save();
      toast('Trade deleted', 'success');
      closeModal('tradeModal');
      renderHistory();
      if (document.getElementById('page-dashboard').classList.contains('active')) renderDashboard();
    });
  }

  // ─── Analytics ───────────────────────────────────────────
  function renderAnalytics() {
    const trades = getActiveTrades();
    const stats = computeStats(trades);
    const cards = [
      { label: 'Win Rate', value: fmt(stats.winRate, 1) + '%', cls: 'neutral' },
      { label: 'Profit Factor', value: typeof stats.profitFactor === 'string' ? stats.profitFactor : fmt(stats.profitFactor), cls: 'neutral' },
      { label: 'Avg R:R', value: fmt(stats.avgRR), cls: 'neutral' },
      { label: 'Expectancy', value: fmtCurrency(stats.expectancy), cls: stats.expectancy >= 0 ? 'profit' : 'loss' },
      { label: 'Net Profit', value: fmtCurrency(stats.netPnL), cls: stats.netPnL >= 0 ? 'profit' : 'loss' },
      { label: 'Total Loss', value: fmtCurrency(stats.totalLoss), cls: 'loss' },
      { label: 'Avg Daily P&L', value: fmtCurrency(stats.avgDaily), cls: 'neutral' },
      { label: 'Avg Monthly P&L', value: fmtCurrency(stats.avgMonthly), cls: 'neutral' },
      { label: 'Max Drawdown', value: fmtCurrency(stats.maxDrawdown), cls: 'loss' },
      { label: 'Longest Win Streak', value: stats.longestWinStreak, cls: 'profit' },
      { label: 'Longest Loss Streak', value: stats.longestLossStreak, cls: 'loss' }
    ];
    document.getElementById('analyticsStats').innerHTML = cards.map(c =>
      `<div class="stat-card"><div class="stat-label">${c.label}</div><div class="stat-value ${c.cls}">${c.value}</div></div>`
    ).join('');

    // Day of week
    const dowMap = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    trades.forEach(t => {
      const d = new Date(t.date + 'T00:00:00').getDay();
      dowMap[d] += calcPnL(t).net;
    });
    const dowLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const d = chartDefaults();
    destroyChart('dow');
    charts.dow = new Chart(document.getElementById('dowChart'), {
      type: 'bar',
      data: {
        labels: dowLabels,
        datasets: [{
          data: dowLabels.map((_, i) => dowMap[i]),
          backgroundColor: dowLabels.map((_, i) => dowMap[i] >= 0 ? 'rgba(63,185,80,0.7)' : 'rgba(248,81,73,0.7)')
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color }, grid: { display: false } },
          y: { ticks: { color: d.color }, grid: { color: d.grid } }
        }
      }
    });

    // Month performance
    const monMap = {};
    trades.forEach(t => {
      const m = t.date.slice(0, 7);
      monMap[m] = (monMap[m] || 0) + calcPnL(t).net;
    });
    const monKeys = Object.keys(monMap).sort();
    destroyChart('monthPerf');
    charts.monthPerf = new Chart(document.getElementById('monthChart'), {
      type: 'bar',
      data: {
        labels: monKeys.length ? monKeys : ['—'],
        datasets: [{
          data: monKeys.length ? monKeys.map(k => monMap[k]) : [0],
          backgroundColor: (monKeys.length ? monKeys.map(k => monMap[k]) : [0]).map(v => v >= 0 ? 'rgba(88,166,255,0.7)' : 'rgba(248,81,73,0.7)')
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color }, grid: { display: false } },
          y: { ticks: { color: d.color }, grid: { color: d.grid } }
        }
      }
    });

    // Direction
    const dirMap = { Long: 0, Short: 0 };
    trades.forEach(t => { dirMap[t.direction] = (dirMap[t.direction] || 0) + calcPnL(t).net; });
    destroyChart('direction');
    charts.direction = new Chart(document.getElementById('directionChart'), {
      type: 'doughnut',
      data: {
        labels: ['Long', 'Short'],
        datasets: [{ data: [dirMap.Long, dirMap.Short], backgroundColor: ['#3fb950', '#58a6ff'], borderWidth: 0 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { color: d.color, boxWidth: 12 } } }
      }
    });

    // Emotion
    const emoMap = {};
    trades.forEach(t => {
      const e = t.emotionalState || 'Unknown';
      emoMap[e] = (emoMap[e] || 0) + calcPnL(t).net;
    });
    const emoKeys = Object.keys(emoMap);
    destroyChart('emotion');
    charts.emotion = new Chart(document.getElementById('emotionChart'), {
      type: 'bar',
      data: {
        labels: emoKeys.length ? emoKeys : ['—'],
        datasets: [{
          data: emoKeys.length ? emoKeys.map(k => emoMap[k]) : [0],
          backgroundColor: 'rgba(88,166,255,0.7)'
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: d.color }, grid: { color: d.grid } },
          y: { ticks: { color: d.color }, grid: { display: false } }
        }
      }
    });

    // Behavior insights
    const sessionMap = {};
    const assetMap = {};
    const stratMap = {};
    trades.forEach(t => {
      const net = calcPnL(t).net;
      const sess = t.session || 'Other';
      sessionMap[sess] = (sessionMap[sess] || 0) + net;
      assetMap[t.asset] = (assetMap[t.asset] || 0) + net;
      const s = t.strategy || 'Unspecified';
      stratMap[s] = (stratMap[s] || 0) + net;
    });
    const bestSession = Object.entries(sessionMap).sort((a, b) => b[1] - a[1])[0];
    const bestMarket = Object.entries(
      trades.reduce((m, t) => { m[t.marketType] = (m[t.marketType] || 0) + calcPnL(t).net; return m; }, {})
    ).sort((a, b) => b[1] - a[1])[0];
    const bestAsset = Object.entries(assetMap).sort((a, b) => b[1] - a[1])[0];
    const bestStrat = Object.entries(stratMap).sort((a, b) => b[1] - a[1])[0];
    const worstStrat = Object.entries(stratMap).sort((a, b) => a[1] - b[1])[0];

    const insights = [
      { label: 'Best Session', value: bestSession ? `${bestSession[0]} (${fmtCurrency(bestSession[1])})` : '—' },
      { label: 'Most Profitable Market', value: bestMarket ? `${bestMarket[0]} (${fmtCurrency(bestMarket[1])})` : '—' },
      { label: 'Most Profitable Asset', value: bestAsset ? `${bestAsset[0]} (${fmtCurrency(bestAsset[1])})` : '—' },
      { label: 'Best Strategy', value: bestStrat ? `${bestStrat[0]} (${fmtCurrency(bestStrat[1])})` : '—' },
      { label: 'Worst Strategy', value: worstStrat ? `${worstStrat[0]} (${fmtCurrency(worstStrat[1])})` : '—' }
    ];
    document.getElementById('behaviorInsights').innerHTML = insights.map(i =>
      `<div class="insight-item"><div class="insight-label">${i.label}</div><div class="insight-value">${i.value}</div></div>`
    ).join('');
  }

  // ─── Calendar ────────────────────────────────────────────
  function renderCalendar() {
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    document.getElementById('calendarMonthLabel').textContent =
      calendarDate.toLocaleString('default', { month: 'long', year: 'numeric' });

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const trades = getActiveTrades();
    const dayMap = {};
    const dayCount = {};
    trades.forEach(t => {
      if (!t.date.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`)) return;
      dayMap[t.date] = (dayMap[t.date] || 0) + calcPnL(t).net;
      dayCount[t.date] = (dayCount[t.date] || 0) + 1;
    });

    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    let html = names.map(n => `<div class="cal-day-name">${n}</div>`).join('');

    for (let i = 0; i < firstDay; i++) {
      html += `<div class="cal-day other-month"></div>`;
    }
    const today = todayStr();
    let monthPnL = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const pnl = dayMap[dateStr];
      const count = dayCount[dateStr] || 0;
      let cls = 'cal-day';
      if (dateStr === today) cls += ' today';
      if (pnl != null) {
        if (pnl > 0) cls += ' profit-day';
        else if (pnl < 0) cls += ' loss-day';
        else cls += ' be-day';
        monthPnL += pnl;
      }
      html += `<div class="${cls}" data-date="${dateStr}">
        <span class="cal-day-num">${d}</span>
        ${pnl != null ? `<span class="cal-day-pnl ${pnl >= 0 ? 'profit' : 'loss'}">${pnl >= 0 ? '+' : ''}${fmt(pnl, 0)}</span>` : ''}
        ${count ? `<span class="cal-day-count">${count}t</span>` : ''}
      </div>`;
    }
    document.getElementById('calendarGrid').innerHTML = html;
    document.getElementById('calendarSummary').innerHTML = `
      <span>Month P&L: <strong class="${monthPnL >= 0 ? 'profit' : 'loss'}">${fmtCurrency(monthPnL)}</strong></span>
      <span>Trading days: <strong>${Object.keys(dayMap).length}</strong></span>
    `;
    document.getElementById('dayTradesCard').style.display = 'none';
  }

  function showDayTrades(dateStr) {
    const trades = getActiveTrades().filter(t => t.date === dateStr);
    document.getElementById('dayTradesTitle').textContent = `Trades on ${fmtDate(dateStr)}`;
    const card = document.getElementById('dayTradesCard');
    if (!trades.length) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    document.getElementById('dayTradesList').innerHTML = `
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Asset</th><th>Dir</th><th>Net P&L</th><th>Result</th><th></th></tr></thead>
        <tbody>${trades.map(t => {
          const { net } = calcPnL(t);
          return `<tr>
            <td>${t.asset}</td><td>${t.direction}</td>
            <td class="${net >= 0 ? 'profit' : 'loss'}">${fmtCurrency(net)}</td>
            <td><span class="result-badge ${t.result.toLowerCase()}">${t.result}</span></td>
            <td><button class="btn-icon" data-view="${t.id}"><i data-lucide="eye"></i></button></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
    lucide.createIcons();
  }

  // ─── Accounts ────────────────────────────────────────────
  function renderAccounts() {
    const grid = document.getElementById('accountsGrid');
    if (!state.accounts.length) {
      grid.innerHTML = '<div class="empty-state"><p>No accounts yet.</p></div>';
      return;
    }
    grid.innerHTML = state.accounts.map(a => {
      const bal = getAccountBalance(a.id);
      const isActive = a.id === state.activeAccountId;
      return `<div class="account-card ${isActive ? 'active' : ''}">
        <h4>${a.name} ${isActive ? '<span class="badge">Active</span>' : ''}</h4>
        <div class="account-meta">${a.broker || 'No broker'} · ${a.market} · ${a.currency || 'USD'}</div>
        <div class="account-balance">${fmtCurrency(bal)}</div>
        <div class="account-meta">Starting: ${fmtCurrency(a.startingBalance)} · Created: ${fmtDate(a.created)}</div>
        <div class="account-actions">
          ${!isActive ? `<button class="btn btn-secondary btn-sm" data-activate="${a.id}">Activate</button>` : ''}
          <button class="btn btn-secondary btn-sm" data-edit-acc="${a.id}">Edit</button>
          <button class="btn btn-danger btn-sm" data-del-acc="${a.id}">Delete</button>
        </div>
      </div>`;
    }).join('');
  }

  function showAccountForm(acc) {
    document.getElementById('accountFormCard').style.display = 'block';
    if (acc) {
      document.getElementById('accountFormTitle').textContent = 'Edit Account';
      document.getElementById('accountId').value = acc.id;
      document.getElementById('accountName').value = acc.name;
      document.getElementById('broker').value = acc.broker || '';
      document.getElementById('accountMarket').value = acc.market || 'Mixed';
      document.getElementById('startingBalance').value = acc.startingBalance;
      document.getElementById('accountCurrency').value = acc.currency || 'USD';
      document.getElementById('accountCreated').value = acc.created || todayStr();
    } else {
      document.getElementById('accountFormTitle').textContent = 'New Account';
      document.getElementById('accountForm').reset();
      document.getElementById('accountId').value = '';
      document.getElementById('accountCreated').value = todayStr();
      document.getElementById('startingBalance').value = '10000';
    }
  }

  function saveAccount(e) {
    e.preventDefault();
    const id = document.getElementById('accountId').value || uid();
    const acc = {
      id,
      name: document.getElementById('accountName').value.trim(),
      broker: document.getElementById('broker').value.trim(),
      market: document.getElementById('accountMarket').value,
      startingBalance: Number(document.getElementById('startingBalance').value),
      currency: document.getElementById('accountCurrency').value,
      created: document.getElementById('accountCreated').value || todayStr()
    };
    const idx = state.accounts.findIndex(a => a.id === id);
    if (idx >= 0) state.accounts[idx] = acc;
    else {
      state.accounts.push(acc);
      if (!state.activeAccountId) state.activeAccountId = id;
    }
    save();
    renderAccountSwitcher();
    document.getElementById('accountFormCard').style.display = 'none';
    renderAccounts();
    toast('Account saved', 'success');
  }

  // ─── Risk ────────────────────────────────────────────────
  function renderRisk() {
    const trades = getActiveTrades();
    const stats = computeStats(trades);
    const balance = getAccountBalance(state.activeAccountId);
    const acc = state.accounts.find(a => a.id === state.activeAccountId);
    const rs = state.riskSettings;

    const cards = [
      { label: 'Starting Balance', value: fmtCurrency(acc ? acc.startingBalance : 0), cls: 'neutral' },
      { label: 'Current Balance', value: fmtCurrency(balance), cls: 'neutral' },
      { label: 'Risk per Trade', value: (rs.riskPerTrade || 1) + '%', cls: 'neutral' },
      { label: 'Max Drawdown', value: fmtCurrency(stats.maxDrawdown), cls: 'loss' },
      { label: 'Daily Loss Limit', value: rs.dailyLossLimit ? fmtCurrency(rs.dailyLossLimit) : 'Not set', cls: 'neutral' }
    ];
    document.getElementById('riskStats').innerHTML = cards.map(c =>
      `<div class="stat-card"><div class="stat-label">${c.label}</div><div class="stat-value ${c.cls}">${c.value}</div></div>`
    ).join('');

    document.getElementById('calcBalance').value = balance.toFixed(2);
    document.getElementById('riskPerTrade').value = rs.riskPerTrade || 1;
    document.getElementById('dailyLossLimit').value = rs.dailyLossLimit || 0;
    document.getElementById('maxDrawdownLimit').value = rs.maxDrawdownLimit || 10;
  }

  function updatePosSizeCalc() {
    const bal = Number(document.getElementById('calcBalance').value) || 0;
    const pct = Number(document.getElementById('calcRiskPct').value) || 0;
    const entry = Number(document.getElementById('calcEntry').value) || 0;
    const stop = Number(document.getElementById('calcStop').value) || 0;
    const riskAmt = bal * (pct / 100);
    document.getElementById('riskAmtResult').textContent = fmtCurrency(riskAmt);
    if (entry && stop && entry !== stop) {
      const riskPerUnit = Math.abs(entry - stop);
      const size = riskAmt / riskPerUnit;
      document.getElementById('posSizeResult').textContent = fmt(size, 4);
    } else {
      document.getElementById('posSizeResult').textContent = '—';
    }
  }

  function updateRRCalc() {
    const entry = Number(document.getElementById('rrEntry').value);
    const stop = Number(document.getElementById('rrStop').value);
    const target = Number(document.getElementById('rrTarget').value);
    if (entry && stop && target) {
      const risk = Math.abs(entry - stop);
      const reward = Math.abs(target - entry);
      if (risk > 0) {
        document.getElementById('rrResult').textContent = '1 : ' + (reward / risk).toFixed(2);
        return;
      }
    }
    document.getElementById('rrResult').textContent = '—';
  }

  // ─── Goals ───────────────────────────────────────────────
  function getGoalProgress(goal) {
    const trades = getActiveTrades();
    const now = new Date();
    let filtered = trades;
    if (goal.period === 'month') {
      const prefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      filtered = trades.filter(t => t.date.startsWith(prefix));
    } else if (goal.period === 'week') {
      const day = now.getDay();
      const monday = new Date(now);
      monday.setDate(now.getDate() - ((day + 6) % 7));
      const start = monday.toISOString().slice(0, 10);
      filtered = trades.filter(t => t.date >= start);
    }
    const stats = computeStats(filtered);
    let current = 0;
    switch (goal.type) {
      case 'monthly_profit':
      case 'custom':
        current = stats.netPnL;
        break;
      case 'weekly_trades':
      case 'trading_days':
        current = goal.type === 'trading_days' ? stats.tradingDays : filtered.length;
        break;
      case 'max_trades_day': {
        const counts = {};
        filtered.forEach(t => { counts[t.date] = (counts[t.date] || 0) + 1; });
        current = Math.max(0, ...Object.values(counts), 0);
        break;
      }
      case 'win_rate':
        current = stats.winRate;
        break;
      case 'max_daily_loss': {
        const days = stats.dayMap || {};
        const min = Math.min(0, ...Object.values(days), 0);
        current = Math.abs(min);
        break;
      }
      case 'discipline': {
        const revs = state.reviews.filter(r => r.accountId === state.activeAccountId);
        if (revs.length) {
          current = revs.reduce((s, r) => s + (Number(r.disciplineScore) || 0), 0) / revs.length;
        }
        break;
      }
      default:
        current = stats.netPnL;
    }
    const target = Number(goal.target) || 1;
    const pct = Math.min(100, Math.max(0, (current / target) * 100));
    return { current, target, pct };
  }

  function renderGoals() {
    const list = document.getElementById('goalsList');
    const goals = state.goals.filter(g => !g.accountId || g.accountId === state.activeAccountId);
    if (!goals.length) {
      list.innerHTML = '<div class="empty-state"><p>No goals set. Add a goal to track your progress.</p></div>';
      return;
    }
    list.innerHTML = goals.map(g => {
      const { current, target, pct } = getGoalProgress(g);
      return `<div class="goal-item">
        <div class="goal-header">
          <h4>${g.name}</h4>
          <div>
            <button class="btn-icon" data-edit-goal="${g.id}"><i data-lucide="pencil"></i></button>
            <button class="btn-icon" data-del-goal="${g.id}"><i data-lucide="trash-2"></i></button>
          </div>
        </div>
        <div class="goal-progress-bar">
          <div class="goal-progress-fill ${pct >= 100 ? 'complete' : ''}" style="width:${pct}%"></div>
        </div>
        <div class="goal-meta">
          <span>${fmt(current)} / ${fmt(target)} (${fmt(pct, 0)}%)</span>
          <span>${g.period}</span>
        </div>
      </div>`;
    }).join('');
    lucide.createIcons();
  }

  function showGoalForm(goal) {
    document.getElementById('goalFormCard').style.display = 'block';
    if (goal) {
      document.getElementById('goalFormTitle').textContent = 'Edit Goal';
      document.getElementById('goalId').value = goal.id;
      document.getElementById('goalType').value = goal.type;
      document.getElementById('goalName').value = goal.name;
      document.getElementById('goalTarget').value = goal.target;
      document.getElementById('goalPeriod').value = goal.period || 'month';
    } else {
      document.getElementById('goalFormTitle').textContent = 'New Goal';
      document.getElementById('goalForm').reset();
      document.getElementById('goalId').value = '';
    }
  }

  function saveGoal(e) {
    e.preventDefault();
    const id = document.getElementById('goalId').value || uid();
    const goal = {
      id,
      accountId: state.activeAccountId,
      type: document.getElementById('goalType').value,
      name: document.getElementById('goalName').value.trim(),
      target: Number(document.getElementById('goalTarget').value),
      period: document.getElementById('goalPeriod').value
    };
    const idx = state.goals.findIndex(g => g.id === id);
    if (idx >= 0) state.goals[idx] = goal;
    else state.goals.push(goal);
    save();
    document.getElementById('goalFormCard').style.display = 'none';
    renderGoals();
    toast('Goal saved', 'success');
  }

  // ─── Reviews ─────────────────────────────────────────────
  function renderReviews() {
    document.getElementById('reviewDate').value = todayStr();
    const list = state.reviews
      .filter(r => r.accountId === state.activeAccountId)
      .sort((a, b) => b.date.localeCompare(a.date));
    const el = document.getElementById('reviewsList');
    if (!list.length) {
      el.innerHTML = '<div class="empty-state"><p>No reviews yet. Complete a review above.</p></div>';
      return;
    }
    el.innerHTML = list.map(r => `
      <div class="review-item">
        <h4>${r.type.charAt(0).toUpperCase() + r.type.slice(1)} · ${fmtDate(r.date)} · Score: ${r.disciplineScore || '—'}/10</h4>
        <p>${r.learned ? 'Learned: ' + r.learned.slice(0, 120) : ''}${r.improve ? ' · Improve: ' + r.improve.slice(0, 80) : ''}</p>
      </div>
    `).join('');
  }

  function saveReview(e) {
    e.preventDefault();
    const review = {
      id: uid(),
      accountId: state.activeAccountId,
      type: document.getElementById('reviewType').value,
      date: document.getElementById('reviewDate').value || todayStr(),
      followPlan: document.getElementById('revFollowPlan').value,
      risk: document.getElementById('revRisk').value,
      setup: document.getElementById('revSetup').value,
      emotional: document.getElementById('revEmotional').value,
      disciplineScore: document.getElementById('disciplineScore').value,
      learned: document.getElementById('revLearned').value.trim(),
      improve: document.getElementById('revImprove').value.trim(),
      mistakes: document.getElementById('revMistakes').value.trim()
    };
    state.reviews.push(review);
    save();
    document.getElementById('reviewForm').reset();
    document.getElementById('reviewDate').value = todayStr();
    renderReviews();
    toast('Review saved', 'success');
  }

  // ─── Settings ────────────────────────────────────────────
  function loadSettingsForm() {
    document.getElementById('themeMode').value = state.settings.theme || 'dark';
    document.getElementById('currency').value = state.settings.currency || 'USD';
    document.getElementById('dateFormat').value = state.settings.dateFormat || 'YYYY-MM-DD';
    document.getElementById('defaultMarket').value = state.settings.defaultMarket || 'Stocks';
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.settings.theme === 'light' ? 'light' : 'dark');
  }

  function saveSettings(e) {
    e.preventDefault();
    state.settings.theme = document.getElementById('themeMode').value;
    state.settings.currency = document.getElementById('currency').value;
    state.settings.dateFormat = document.getElementById('dateFormat').value;
    state.settings.defaultMarket = document.getElementById('defaultMarket').value;
    save();
    applyTheme();
    toast('Settings saved', 'success');
    // Refresh charts with new theme colors
    if (document.getElementById('page-dashboard').classList.contains('active')) renderDashboard();
  }

  // ─── Import / Export ─────────────────────────────────────
  function exportCSV() {
    const trades = getActiveTrades();
    if (!trades.length) { toast('No trades to export', 'info'); return; }
    const headers = ['id','date','session','marketType','asset','direction','entryPrice','exitPrice','positionSize','stopLoss','takeProfit','riskAmount','rrRatio','strategy','setup','result','fees','slippage','emotionalState','entryReason','exitReason','mistakes','lessons','notes'];
    const rows = trades.map(t => headers.map(h => {
      let v = t[h];
      if (v == null) v = '';
      v = String(v).replace(/"/g, '""');
      if (v.includes(',') || v.includes('"') || v.includes('\n')) v = `"${v}"`;
      return v;
    }).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    downloadBlob(csv, 't-tracker-trades.csv', 'text/csv');
    toast('CSV exported', 'success');
  }

  function importCSV(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const lines = reader.result.split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) { toast('Empty CSV', 'error'); return; }
        const headers = parseCSVLine(lines[0]);
        let count = 0;
        for (let i = 1; i < lines.length; i++) {
          const vals = parseCSVLine(lines[i]);
          if (vals.length < 5) continue;
          const obj = {};
          headers.forEach((h, idx) => { obj[h] = vals[idx] || ''; });
          const trade = {
            id: obj.id || uid(),
            accountId: state.activeAccountId,
            date: obj.date || todayStr(),
            session: obj.session || '',
            marketType: obj.marketType || 'Stocks',
            asset: obj.asset || '',
            direction: obj.direction === 'Short' ? 'Short' : 'Long',
            entryPrice: Number(obj.entryPrice) || 0,
            exitPrice: Number(obj.exitPrice) || 0,
            positionSize: Number(obj.positionSize) || 0,
            stopLoss: obj.stopLoss ? Number(obj.stopLoss) : null,
            takeProfit: obj.takeProfit ? Number(obj.takeProfit) : null,
            riskAmount: obj.riskAmount ? Number(obj.riskAmount) : null,
            rrRatio: obj.rrRatio ? Number(obj.rrRatio) : null,
            strategy: obj.strategy || '',
            setup: obj.setup || '',
            result: ['Win', 'Loss', 'Breakeven'].includes(obj.result) ? obj.result : 'Win',
            fees: Number(obj.fees) || 0,
            slippage: Number(obj.slippage) || 0,
            emotionalState: obj.emotionalState || '',
            entryReason: obj.entryReason || '',
            exitReason: obj.exitReason || '',
            mistakes: obj.mistakes || '',
            lessons: obj.lessons || '',
            notes: obj.notes || ''
          };
          if (!trade.asset) continue;
          const exists = state.trades.findIndex(t => t.id === trade.id);
          if (exists >= 0) state.trades[exists] = trade;
          else state.trades.push(trade);
          count++;
        }
        save();
        renderHistory();
        toast(`Imported ${count} trade(s)`, 'success');
      } catch (err) {
        toast('Import failed', 'error');
      }
    };
    reader.readAsText(file);
  }

  function parseCSVLine(line) {
    const result = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') inQ = false;
        else cur += c;
      } else {
        if (c === '"') inQ = true;
        else if (c === ',') { result.push(cur); cur = ''; }
        else cur += c;
      }
    }
    result.push(cur);
    return result;
  }

  function exportJSON() {
    downloadBlob(JSON.stringify(state, null, 2), 't-tracker-backup.json', 'application/json');
    toast('Backup downloaded', 'success');
  }

  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data.trades && !data.accounts) {
          toast('Invalid backup file', 'error');
          return;
        }
        confirm('Restore Backup', 'This will replace all current data. Continue?', () => {
          state = { ...state, ...data };
          if (!state.activeAccountId && state.accounts.length) {
            state.activeAccountId = state.accounts[0].id;
          }
          save();
          applyTheme();
          renderAccountSwitcher();
          navigate('dashboard');
          toast('Data restored', 'success');
        });
      } catch (err) {
        toast('Invalid JSON file', 'error');
      }
    };
    reader.readAsText(file);
  }

  function downloadBlob(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function resetAllData() {
    confirm('Reset All Data', 'This will permanently delete all trades, accounts, goals, and reviews. Are you sure?', () => {
      localStorage.removeItem(STORAGE_KEY);
      state = {
        accounts: [],
        trades: [],
        goals: [],
        reviews: [],
        riskSettings: { riskPerTrade: 1, dailyLossLimit: 0, maxDrawdownLimit: 10 },
        settings: { theme: 'dark', currency: 'USD', dateFormat: 'YYYY-MM-DD', defaultMarket: 'Stocks' },
        activeAccountId: null
      };
      load();
      applyTheme();
      renderAccountSwitcher();
      navigate('dashboard');
      toast('All data reset', 'success');
    });
  }

  // ─── Event Binding ───────────────────────────────────────
  function bindEvents() {
    // Nav
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => navigate(btn.dataset.page));
    });

    document.getElementById('sidebarToggle').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('collapsed');
    });

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('open');
    });

    document.getElementById('quickAddTrade').addEventListener('click', () => {
      navigate('journal');
      resetTradeForm();
    });

    document.getElementById('activeAccount').addEventListener('change', e => {
      state.activeAccountId = e.target.value;
      save();
      const page = document.querySelector('.nav-item.active')?.dataset.page || 'dashboard';
      navigate(page);
    });

    // Trade form
    document.getElementById('tradeForm').addEventListener('submit', saveTrade);
    document.getElementById('cancelTradeForm').addEventListener('click', () => {
      resetTradeForm();
      navigate('history');
    });
    ['entryPrice', 'exitPrice', 'positionSize', 'direction', 'fees', 'slippage', 'stopLoss', 'takeProfit'].forEach(id => {
      document.getElementById(id).addEventListener('input', updatePnLPreview);
    });

    // History
    ['searchAsset', 'filterDateFrom', 'filterDateTo', 'filterMarket', 'filterResult', 'filterStrategy'].forEach(id => {
      document.getElementById(id).addEventListener('change', () => { historyPage = 1; renderHistory(); });
      document.getElementById(id).addEventListener('input', () => { historyPage = 1; renderHistory(); });
    });
    document.getElementById('clearFilters').addEventListener('click', () => {
      document.getElementById('searchAsset').value = '';
      document.getElementById('filterDateFrom').value = '';
      document.getElementById('filterDateTo').value = '';
      document.getElementById('filterMarket').value = '';
      document.getElementById('filterResult').value = '';
      document.getElementById('filterStrategy').value = '';
      historyPage = 1;
      renderHistory();
    });

    document.getElementById('historyTable').querySelector('thead').addEventListener('click', e => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      const key = th.dataset.sort;
      if (historySort.key === key) historySort.dir = historySort.dir === 'asc' ? 'desc' : 'asc';
      else { historySort.key = key; historySort.dir = 'desc'; }
      renderHistory();
    });

    document.getElementById('historyPagination').addEventListener('click', e => {
      const btn = e.target.closest('button[data-page]');
      if (!btn || btn.disabled) return;
      historyPage = Number(btn.dataset.page);
      renderHistory();
    });

    document.getElementById('historyBody').addEventListener('click', e => {
      const view = e.target.closest('[data-view]');
      const edit = e.target.closest('[data-edit]');
      const del = e.target.closest('[data-del]');
      if (view) showTradeDetail(view.dataset.view);
      if (edit) {
        const t = state.trades.find(x => x.id === edit.dataset.edit);
        if (t) { navigate('journal'); fillTradeForm(t); }
      }
      if (del) deleteTrade(del.dataset.del);
    });

    document.getElementById('exportCsv').addEventListener('click', exportCSV);
    document.getElementById('importCsv').addEventListener('change', e => {
      if (e.target.files[0]) importCSV(e.target.files[0]);
      e.target.value = '';
    });

    // Modal
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.getElementById('confirmOk').addEventListener('click', () => {
      closeModal('confirmModal');
      if (confirmCallback) { confirmCallback(); confirmCallback = null; }
    });
    document.getElementById('editFromModal').addEventListener('click', function () {
      const id = this.dataset.id;
      closeModal('tradeModal');
      const t = state.trades.find(x => x.id === id);
      if (t) { navigate('journal'); fillTradeForm(t); }
    });
    document.getElementById('deleteFromModal').addEventListener('click', function () {
      deleteTrade(this.dataset.id);
    });

    // Calendar
    document.getElementById('prevMonth').addEventListener('click', () => {
      calendarDate.setMonth(calendarDate.getMonth() - 1);
      renderCalendar();
    });
    document.getElementById('nextMonth').addEventListener('click', () => {
      calendarDate.setMonth(calendarDate.getMonth() + 1);
      renderCalendar();
    });
    document.getElementById('calendarGrid').addEventListener('click', e => {
      const day = e.target.closest('[data-date]');
      if (day) showDayTrades(day.dataset.date);
    });
    document.getElementById('dayTradesList').addEventListener('click', e => {
      const view = e.target.closest('[data-view]');
      if (view) showTradeDetail(view.dataset.view);
    });

    // Accounts
    document.getElementById('addAccountBtn').addEventListener('click', () => showAccountForm(null));
    document.getElementById('cancelAccountForm').addEventListener('click', () => {
      document.getElementById('accountFormCard').style.display = 'none';
    });
    document.getElementById('accountForm').addEventListener('submit', saveAccount);
    document.getElementById('accountsGrid').addEventListener('click', e => {
      const act = e.target.closest('[data-activate]');
      const edit = e.target.closest('[data-edit-acc]');
      const del = e.target.closest('[data-del-acc]');
      if (act) {
        state.activeAccountId = act.dataset.activate;
        save();
        renderAccountSwitcher();
        renderAccounts();
        toast('Account activated', 'success');
      }
      if (edit) {
        const acc = state.accounts.find(a => a.id === edit.dataset.editAcc);
        if (acc) showAccountForm(acc);
      }
      if (del) {
        if (state.accounts.length <= 1) {
          toast('Cannot delete the only account', 'error');
          return;
        }
        confirm('Delete Account', 'Delete this account and all its trades?', () => {
          const id = del.dataset.delAcc;
          state.accounts = state.accounts.filter(a => a.id !== id);
          state.trades = state.trades.filter(t => t.accountId !== id);
          if (state.activeAccountId === id) state.activeAccountId = state.accounts[0].id;
          save();
          renderAccountSwitcher();
          renderAccounts();
          toast('Account deleted', 'success');
        });
      }
    });

    // Risk calcs
    ['calcBalance', 'calcRiskPct', 'calcEntry', 'calcStop'].forEach(id => {
      document.getElementById(id).addEventListener('input', updatePosSizeCalc);
    });
    ['rrEntry', 'rrStop', 'rrTarget'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateRRCalc);
    });
    document.getElementById('riskSettingsForm').addEventListener('submit', e => {
      e.preventDefault();
      state.riskSettings = {
        riskPerTrade: Number(document.getElementById('riskPerTrade').value) || 1,
        dailyLossLimit: Number(document.getElementById('dailyLossLimit').value) || 0,
        maxDrawdownLimit: Number(document.getElementById('maxDrawdownLimit').value) || 10
      };
      save();
      toast('Risk settings saved', 'success');
      renderRisk();
    });

    // Goals
    document.getElementById('addGoalBtn').addEventListener('click', () => showGoalForm(null));
    document.getElementById('cancelGoalForm').addEventListener('click', () => {
      document.getElementById('goalFormCard').style.display = 'none';
    });
    document.getElementById('goalForm').addEventListener('submit', saveGoal);
    document.getElementById('goalsList').addEventListener('click', e => {
      const edit = e.target.closest('[data-edit-goal]');
      const del = e.target.closest('[data-del-goal]');
      if (edit) {
        const g = state.goals.find(x => x.id === edit.dataset.editGoal);
        if (g) showGoalForm(g);
      }
      if (del) {
        confirm('Delete Goal', 'Remove this goal?', () => {
          state.goals = state.goals.filter(g => g.id !== del.dataset.delGoal);
          save();
          renderGoals();
          toast('Goal deleted', 'success');
        });
      }
    });

    // Review
    document.getElementById('reviewForm').addEventListener('submit', saveReview);

    // Settings
    document.getElementById('settingsForm').addEventListener('submit', saveSettings);
    document.getElementById('exportJson').addEventListener('click', exportJSON);
    document.getElementById('importJson').addEventListener('change', e => {
      if (e.target.files[0]) importJSON(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('resetData').addEventListener('click', resetAllData);

    // Close modal on backdrop
    document.querySelectorAll('.modal').forEach(m => {
      m.addEventListener('click', e => {
        if (e.target === m) closeModal(m.id);
      });
    });
  }

  // ─── Init ────────────────────────────────────────────────
  function init() {
    load();
    applyTheme();
    bindEvents();
    renderAccountSwitcher();
    lucide.createIcons();
    navigate('dashboard');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

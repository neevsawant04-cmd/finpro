"use strict";

var lastPayload = null;
var otherPayload = null;
var riskChart = null;
var currentPage = 1;
var otherCurrentPage = 1;
var byId = function (id) { return document.getElementById(id); };

function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/[&<>"']/g, function (ch) {
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch];
    });
}
function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  var n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function percent(value) {
  var n = numberOrNull(value);
  return n === null ? "—" : (n * 100).toFixed(2) + "%";
}
function money(value) {
  var n = numberOrNull(value);
  return n === null ? "—" : "₹" + n.toLocaleString("en-IN", {minimumFractionDigits:2, maximumFractionDigits:2});
}
function fixed(value) {
  var n = numberOrNull(value);
  return n === null ? "—" : n.toFixed(2);
}
function inputNumber(id, fallback, lower, upper) {
  var value=Number(byId(id).value);
  if (!Number.isFinite(value)) value=fallback;
  return Math.max(lower,Math.min(upper,value));
}
function setStatus(message) { byId("runStatus").textContent = message; }

function renderScreen(payload) {
  lastPayload = payload;
  var stocks = payload.stocks || [];
  byId("resultsBody").innerHTML = stocks.map(function (s) {
    var ready = s.status === "ready";
    var pill = s.prediction === "UP" ? "up" : s.prediction === "DOWN" ? "down" : "flat";
    var range = ready ? money(s.forecast_lower_price) + " – " + money(s.forecast_upper_price) : "—";
    var search = (s.ticker + " " + s.prediction + " " + s.status + " " + (s.history_quality || "")).toLowerCase();
    return '<tr data-ticker="' + escapeHtml(s.ticker) + '" data-search="' + escapeHtml(search) + '">' +
      '<td class="ticker">' + escapeHtml(s.ticker) + '</td>' +
      '<td class="' + (ready ? "status-ready" : "status-unavailable") + '">' + (ready ? "Ready" : "Unavailable") + '</td>' +
      '<td class="quality-label">' + escapeHtml(s.history_quality || "unknown") + '</td>' +
      '<td><span class="pill ' + pill + '">' + escapeHtml(s.prediction || "N/A") + '</span></td>' +
      '<td>' + money(s.current_price) + '</td><td>' + percent(s.forecast_return) + '</td>' +
      '<td>' + money(s.forecast_price) + '</td><td>' + range + '</td><td>' + percent(s.cagr) + '</td>' +
      '<td>' + percent(s.expected_return) + '</td><td>' + percent(s.return_signal_weight) + '</td>' +
      '<td>' + percent(s.validation_mae_return) + '</td><td>' + (s.validation_count || 0) + '</td>' +
      '<td>' + percent(s.volatility) + '</td><td>' + percent(s.historical_volatility) + '</td>' +
      '<td>' + percent(s.var95_1m) + '</td><td>' + percent(s.cvar95_1m) + '</td>' +
      '<td>' + percent(s.worst_1m_loss) + '</td><td>' + fixed(s.beta) + '</td>' +
      '<td>' + percent(s.max_drawdown) + '</td><td>' + fixed(s.sharpe) + '</td>' +
      '<td>' + fixed(s.sortino) + '</td><td>' + percent(s.jensen_alpha) + '</td>' +
      '<td>' + fixed(s.r_squared) + '</td></tr>';
  }).join("");

  var available = stocks.filter(function (s) { return s.status === "ready"; });
  var avg = available.length ? available.reduce(function (sum, s) {
    return sum + (numberOrNull(s.forecast_return) || 0);
  }, 0) / available.length : null;
  var vols = available.map(function (s) { return numberOrNull(s.volatility); })
    .filter(function (v) { return v !== null; }).sort(function (a, b) { return a - b; });
  var median = vols.length ? vols[Math.floor(vols.length / 2)] : null;
  var cards = [
    [available.length + " / " + stocks.length, "stocks with usable adjusted prices on this page"],
    [payload.universe_count || stocks.length, (payload.universe_label || "NSE") + " constituents"],
    [(payload.page || 1) + " / " + (payload.total_pages || 1), "current page / pages in universe"],
    [percent(avg), "mean one-month point estimate"],
    [percent(median), "median EWMA annual volatility"]
  ];
  byId("summary").innerHTML = cards.map(function (item) {
    return '<div class="summary-card"><strong>' + escapeHtml(item[0]) +
      '</strong><span>' + escapeHtml(item[1]) + '</span></div>';
  }).join("");

  var unavailable = stocks.filter(function (s) { return s.status !== "ready"; });
  var warnings = [];
  if (payload.universe_warning) warnings.push(payload.universe_warning);
  if (unavailable.length) warnings.push(unavailable.length + " symbols returned no usable prices.");
  var notice = byId("universeWarning");
  notice.innerHTML = warnings.map(escapeHtml).join("<br>");
  notice.classList.toggle("hidden", warnings.length === 0);
  notice.classList.toggle("error", unavailable.length > 0);

  if (unavailable.length) {
    byId("dataIssues").innerHTML = "<strong>Data loading details</strong><ul>" +
      unavailable.map(function (s) {
        return "<li><b>" + escapeHtml(s.ticker) + ":</b> " +
          escapeHtml(s.error || "No price history returned.") + "</li>";
      }).join("") + "</ul>";
    byId("dataIssues").classList.remove("hidden");
  } else {
    byId("dataIssues").classList.add("hidden");
    byId("dataIssues").innerHTML = "";
  }
  renderStockCards(stocks, "stockCharts", payload);
  byId("pageInfo").textContent = (payload.universe_label || "NSE") + " · page " +
    (payload.page || 1) + " of " + (payload.total_pages || 1) + " · " +
    (payload.universe_count || stocks.length) + " constituents";
  byId("previousPageButton").disabled = (payload.page || 1) <= 1;
  byId("nextPageButton").disabled = (payload.page || 1) >= (payload.total_pages || 1);
  byId("downloadButton").disabled = stocks.length === 0;
  setStatus("Loaded " + available.length + " of " + stocks.length +
    " symbols on page " + (payload.page || 1) + ". Forecast settings and per-stock calculation are unchanged.");
  applyFilters();
}

function renderRiskChart(stocks, universeLabel) {
  if (riskChart) riskChart.destroy();
  var points = stocks.filter(function (s) {
    return numberOrNull(s.volatility) !== null && numberOrNull(s.expected_return) !== null;
  }).map(function (s) {
    return {x:s.volatility * 100, y:s.expected_return * 100, ticker:s.ticker,
      forecast:s.forecast_return, beta:s.beta};
  });
  riskChart = new Chart(byId("riskReturnChart"), {
    type:"scatter",
    data:{datasets:[{label:(universeLabel || "NSE") + " stocks on this page", data:points, backgroundColor:"#ffcc3e", pointRadius:6}]},
    options:{
      responsive:true, maintainAspectRatio:false,
      plugins:{legend:{labels:{color:"#c9cbd0"}}, tooltip:{callbacks:{label:function (ctx) {
        var p=ctx.raw;
        return p.ticker + ": vol " + p.x.toFixed(1) + "%, return " + p.y.toFixed(1) +
          "%, forecast " + percent(p.forecast) + ", beta " + fixed(p.beta);
      }}}},
      scales:{
        x:{title:{display:true,text:"EWMA annual volatility (%)",color:"#c9cbd0"},ticks:{color:"#a5a8ad"},grid:{color:"#303237"}},
        y:{title:{display:true,text:"Shrunk annual return estimate (%)",color:"#c9cbd0"},ticks:{color:"#a5a8ad"},grid:{color:"#303237"}}
      }
    }
  });
}

function filterBound(id) {
  var raw=byId(id).value.trim();
  if (!raw) return null;
  var value=Number(raw);
  return Number.isFinite(value)?value:null;
}

function getFilteredStocks() {
  return getFilteredStocksFor(lastPayload, "");
}

function getFilteredStocksFor(payload, prefix) {
  if (!payload) return [];
  var ids=prefix ? {
    search:"otherFilterInput", minPrice:"otherMinPriceFilter", maxPrice:"otherMaxPriceFilter",
    minReturn:"otherMinReturnFilter", maxReturn:"otherMaxReturnFilter", maxVol:"otherMaxVolFilter",
    direction:"otherDirectionFilter", quality:"otherQualityFilter"
  } : {
    search:"filterInput", minPrice:"minPriceFilter", maxPrice:"maxPriceFilter",
    minReturn:"minReturnFilter", maxReturn:"maxReturnFilter", maxVol:"maxVolFilter",
    direction:"directionFilter", quality:"qualityFilter"
  };
  var query=byId(ids.search).value.trim().toLowerCase();
  var minPrice=filterBound(ids.minPrice), maxPrice=filterBound(ids.maxPrice);
  var minReturn=filterBound(ids.minReturn), maxReturn=filterBound(ids.maxReturn);
  var maxVol=filterBound(ids.maxVol);
  var direction=byId(ids.direction).value;
  var quality=byId(ids.quality).value;
  return (payload.stocks||[]).filter(function (stock) {
    var search=(stock.ticker+" "+stock.prediction+" "+stock.status+" "+(stock.history_quality||"")).toLowerCase();
    var price=numberOrNull(stock.current_price);
    var predictedReturn=numberOrNull(stock.forecast_return);
    var volatility=numberOrNull(stock.volatility);
    var returnPercent=predictedReturn===null?null:predictedReturn*100;
    var volatilityPercent=volatility===null?null:volatility*100;
    if (query && !search.includes(query)) return false;
    if (minPrice!==null && (price===null || price<minPrice)) return false;
    if (maxPrice!==null && (price===null || price>maxPrice)) return false;
    if (minReturn!==null && (returnPercent===null || returnPercent<minReturn)) return false;
    if (maxReturn!==null && (returnPercent===null || returnPercent>maxReturn)) return false;
    if (maxVol!==null && (volatilityPercent===null || volatilityPercent>maxVol)) return false;
    if (direction && stock.prediction!==direction) return false;
    if (quality && stock.history_quality!==quality) return false;
    return true;
  });
}

function applyFilters() {
  if (!lastPayload) return;
  var matching=getFilteredStocks();
  var tickers=new Set(matching.map(function (stock) { return stock.ticker; }));
  document.querySelectorAll("#resultsBody tr[data-ticker]").forEach(function (row) {
    row.hidden=!tickers.has(row.dataset.ticker);
  });
  document.querySelectorAll("#stockCharts details[data-ticker]").forEach(function (card) {
    card.hidden=!tickers.has(card.dataset.ticker);
  });
  var emptyRow=byId("filterEmptyRow");
  if (!matching.length && !emptyRow) {
    emptyRow=document.createElement("tr");
    emptyRow.id="filterEmptyRow";
    emptyRow.innerHTML='<td colspan="24" class="empty-state">No stocks on this page match these filters.</td>';
    byId("resultsBody").appendChild(emptyRow);
  } else if (matching.length && emptyRow) {
    emptyRow.remove();
  }
  var pageStocks=lastPayload.stocks||[];
  byId("filterSummary").textContent="Showing "+matching.length+" of "+pageStocks.length+
    " stocks on this page. Filters do not change the underlying forecast.";
  byId("downloadButton").disabled=matching.length===0;
  renderRiskChart(matching.filter(function (stock) { return stock.status==="ready"; }),lastPayload.universe_label);
}

function otherStockRow(stock) {
  var ready=stock.status==="ready";
  var pill=stock.prediction==="UP"?"up":stock.prediction==="DOWN"?"down":"flat";
  return '<tr data-ticker="'+escapeHtml(stock.ticker)+'">'+
    '<td class="ticker">'+escapeHtml(stock.ticker)+'</td>'+
    '<td class="'+(ready?"status-ready":"status-unavailable")+'">'+(ready?"Ready":"Unavailable")+'</td>'+
    '<td class="quality-label">'+escapeHtml(stock.history_quality||"unknown")+'</td>'+
    '<td><span class="pill '+pill+'">'+escapeHtml(stock.prediction||"N/A")+'</span></td>'+
    '<td>'+money(stock.current_price)+'</td><td>'+percent(stock.forecast_return)+'</td>'+
    '<td>'+money(stock.forecast_price)+'</td><td>'+percent(stock.validation_mae_return)+'</td>'+
    '<td>'+(stock.validation_count||0)+'</td><td>'+percent(stock.volatility)+'</td></tr>';
}

function renderOtherScreen(payload) {
  otherPayload=payload;
  var stocks=payload.stocks||[];
  byId("otherResultsBody").innerHTML=stocks.map(otherStockRow).join("");
  renderStockCards(stocks,"otherStockCharts",payload);
  byId("otherPageInfo").textContent=(payload.universe_label||"Other NSE stocks")+" · page "+
    (payload.page||1)+" of "+(payload.total_pages||1)+" · "+
    (payload.universe_count||stocks.length)+" symbols outside NIFTY 500";
  byId("otherPreviousPageButton").disabled=(payload.page||1)<=1;
  byId("otherNextPageButton").disabled=(payload.page||1)>=(payload.total_pages||1);
  var available=stocks.filter(function (stock) { return stock.status==="ready"; }).length;
  byId("otherRunStatus").textContent="Loaded "+available+" of "+stocks.length+
    " symbols on this other-stocks page.";
  var warnings=[];
  if(payload.universe_warning) warnings.push(payload.universe_warning);
  var unavailable=stocks.length-available;
  if(unavailable) warnings.push(unavailable+" symbols on this page have no usable adjusted prices.");
  var notice=byId("otherUniverseWarning");
  notice.innerHTML=warnings.map(escapeHtml).join("<br>");
  notice.classList.toggle("hidden",warnings.length===0);
  notice.classList.toggle("error",unavailable>0);
  applyOtherFilters();
}

function applyOtherFilters() {
  if(!otherPayload) return;
  var matching=getFilteredStocksFor(otherPayload,"other");
  var tickers=new Set(matching.map(function(stock){return stock.ticker;}));
  document.querySelectorAll("#otherResultsBody tr[data-ticker]").forEach(function(row){row.hidden=!tickers.has(row.dataset.ticker);});
  document.querySelectorAll("#otherStockCharts details[data-ticker]").forEach(function(card){card.hidden=!tickers.has(card.dataset.ticker);});
  var emptyRow=byId("otherFilterEmptyRow");
  if(!matching.length&&!emptyRow){
    emptyRow=document.createElement("tr");
    emptyRow.id="otherFilterEmptyRow";
    emptyRow.innerHTML='<td colspan="10" class="empty-state">No other stocks on this page match these filters.</td>';
    byId("otherResultsBody").appendChild(emptyRow);
  }else if(matching.length&&emptyRow){emptyRow.remove();}
  byId("otherFilterSummary").textContent="Showing "+matching.length+" of "+(otherPayload.stocks||[]).length+
    " other stocks on this page.";
  byId("otherDownloadButton").disabled=matching.length===0;
}

function renderStockCards(stocks, hostId, payload) {
  var host=byId(hostId||"stockCharts");
  var screen=payload||lastPayload||{};
  host.innerHTML=stocks.map(function (s) {
    var ready=s.status==="ready";
    var info=ready
      ? '<span><b>Forecast price:</b> '+money(s.forecast_price)+'</span>'+
        '<span><b>90% historical range:</b> '+money(s.forecast_lower_price)+' to '+money(s.forecast_upper_price)+'</span>'+
        '<span><b>Bootstrap positive-return share:</b> '+percent(s.probability_positive)+'</span>'+
        '<span><b>History quality:</b> '+escapeHtml(s.history_quality||"unknown")+'</span>'+
        '<span><b>Daily observations:</b> '+(s.observations||0)+' · <b>walk-forward windows:</b> '+(s.validation_count||0)+'</span>'
      : '<span class="status-unavailable">'+escapeHtml(s.error||"Price data unavailable.")+'</span>';
    var note=ready
      ? "Walk-forward points were generated before their target dates. Positive deviation means the actual price finished above the prediction."
      : "Charts are shown for this constituent, but no usable daily prices were returned.";
    var riskFreeRate=screen.annual_risk_free_rate===undefined?0.072:screen.annual_risk_free_rate;
    return '<details class="stock-card panel" data-ticker="'+escapeHtml(s.ticker)+'" data-universe="'+escapeHtml(screen.universe||"nifty500")+'" data-page="'+(screen.page||1)+'" data-page-size="'+(screen.page_size||25)+'" data-period="'+escapeHtml(screen.period||"5y")+'" data-risk-free-rate="'+riskFreeRate+'">'+
      '<summary>'+escapeHtml(s.ticker)+' · '+escapeHtml(s.prediction||"N/A")+' · '+percent(s.forecast_return)+'</summary>'+
      '<div class="stock-card-body"><div class="stock-meta">'+info+'</div>'+
      '<div class="graph-grid">'+
      '<section class="graph-panel"><h3>Adjusted price and 21-session forecast</h3><div class="graph-canvas"><canvas data-chart="forecast"></canvas></div></section>'+
      '<section class="graph-panel"><h3>Walk-forward actual versus predicted price and deviation</h3><div class="graph-canvas"><canvas data-chart="deviation"></canvas></div></section>'+
      '</div><p class="graph-note">'+note+'</p>'+(
        ready ? '<div class="simulation-row"><button class="secondary simulation-button" data-ticker="'+escapeHtml(s.ticker)+'">Run volatility-control simulation</button><span class="simulation-output"></span></div><div class="chart-box simulation-chart hidden"><canvas data-chart="simulation"></canvas></div>' : '')+
      '</div></details>';
  }).join("");

  host.querySelectorAll("details.stock-card").forEach(function (card) {
    card.addEventListener("toggle", function () {
      if (!card.open || card.dataset.charted) return;
      card.dataset.charted="true";
      var stock=stocks.find(function (s) { return s.ticker===card.dataset.ticker; });
      if (!stock || stock.status!=="ready") return;
      makeForecastChart(card.querySelector('[data-chart="forecast"]'), stock);
      makeErrorChart(card.querySelector('[data-chart="deviation"]'), stock);
    });
  });
  host.querySelectorAll(".simulation-button").forEach(function (button) {
    button.addEventListener("click", function () { runSimulation(button); });
  });
}

async function runSimulation(button) {
  button.disabled=true;
  var card=button.closest("details");
  var output=card.querySelector(".simulation-output");
  output.textContent="Running lagged-volatility simulation…";
  var rate=Number(card.dataset.riskFreeRate||0.072);
  var target=inputNumber("targetVol",15,5,40)/100;
  var cost=inputNumber("costBps",10,0,100);
  try {
    var path="/api/simulation/"+encodeURIComponent(button.dataset.ticker)+"?period="+encodeURIComponent(card.dataset.period||byId("period").value)+
      "&universe="+encodeURIComponent(card.dataset.universe||"nifty500")+
      "&page="+(card.dataset.page||1)+"&page_size="+(card.dataset.pageSize||25)+
      "&risk_free_rate="+rate+"&target_volatility="+target+"&cost_bps="+cost;
    var response=await fetch(path,{headers:{Accept:"application/json"}});
    var data=await response.json();
    if (!response.ok) throw new Error(data.error||"Simulation failed.");
    var summary=data.summary;
    output.textContent="After-cost risk-control return "+percent(summary.strategy_total_return)+
      "; buy-and-hold stock "+percent(summary.stock_buy_hold_return)+
      "; estimated cost drag "+percent(summary.estimated_cost_drag)+".";
    var canvas=card.querySelector('[data-chart="simulation"]');
    canvas.closest(".simulation-chart").classList.remove("hidden");
    if (canvas._chart) canvas._chart.destroy();
    canvas._chart=new Chart(canvas,{
      type:"line",data:{labels:data.wealth.map(function (p) { return p.date; }),datasets:[
        {label:"Risk control after costs",data:data.wealth.map(function (p) { return p.risk_control; }),borderColor:"#ffcc3e",pointRadius:0,borderWidth:2},
        {label:"Stock buy-and-hold",data:data.wealth.map(function (p) { return p.buy_hold_stock; }),borderColor:"#64b5f6",pointRadius:0,borderWidth:1.5},
        {label:"NIFTY buy-and-hold",data:data.wealth.map(function (p) { return p.buy_hold_nifty; }),borderColor:"#9c83d4",pointRadius:0,borderWidth:1.5}
      ]},options:chartTheme({x:{ticks:{maxTicksLimit:8}},y:{title:{display:true,text:"Cumulative value, start = 1.0"}}})
    });
  } catch (error) {
    output.textContent=error.message;
  } finally {
    button.disabled=false;
  }
}

function chartTheme(scales) {
  return {
    responsive:true, maintainAspectRatio:false, interaction:{mode:"index",intersect:false},
    plugins:{legend:{position:"bottom",labels:{color:"#bfc2c7",boxWidth:12,font:{size:10}}}},
    scales:Object.fromEntries(Object.entries(scales).map(function (entry) {
      var key=entry[0], settings=entry[1];
      return [key,{ticks:{color:"#9fa2a7",maxTicksLimit:7},grid:{color:"#303237"},...settings}];
    }))
  };
}

function makeForecastChart(canvas, stock) {
  var prices=stock.prices||[];
  if (!prices.length) return;
  var labels=prices.map(function (p) { return p.date; });
  var actual=prices.map(function (p) { return p.price; });
  var future=new Date(labels[labels.length-1]+"T00:00:00");
  future.setDate(future.getDate()+29);
  labels.push(future.toISOString().slice(0,10));
  var forecast=new Array(labels.length).fill(null);
  forecast[forecast.length-2]=actual[actual.length-1];
  forecast[forecast.length-1]=stock.forecast_price;
  var low=new Array(labels.length).fill(null), high=new Array(labels.length).fill(null);
  low[low.length-1]=stock.forecast_lower_price;
  high[high.length-1]=stock.forecast_upper_price;
  new Chart(canvas,{
    type:"line",
    data:{labels:labels,datasets:[
      {label:"Adjusted close",data:actual.concat([null]),borderColor:"#64b5f6",pointRadius:0,borderWidth:2,tension:.16,spanGaps:false},
      {label:"Forecast path",data:forecast,borderColor:"#ffcc3e",borderDash:[7,5],pointRadius:3,borderWidth:2,spanGaps:false},
      {label:"90% lower range",data:low,borderColor:"#80904b",pointRadius:4,pointStyle:"triangle",showLine:false},
      {label:"90% upper range",data:high,borderColor:"#80904b",pointRadius:4,pointStyle:"triangle",showLine:false}
    ]},
    options:chartTheme({y:{title:{display:true,text:"Adjusted price (INR)"}},x:{ticks:{maxTicksLimit:8}}})
  });
}

function makeErrorChart(canvas, stock) {
  var points=stock.validation||[];
  if (!points.length) {
    canvas.parentElement.innerHTML='<div class="empty-state">Need more than one year of daily prices for walk-forward validation.</div>';
    return;
  }
  new Chart(canvas,{
    data:{labels:points.map(function (p) { return p.target_date; }),datasets:[
      {type:"line",label:"Actual price",data:points.map(function (p) { return p.actual_price; }),borderColor:"#64b5f6",pointRadius:2,borderWidth:2,yAxisID:"price"},
      {type:"line",label:"Predicted price",data:points.map(function (p) { return p.predicted_price; }),borderColor:"#ffcc3e",borderDash:[6,4],pointRadius:2,borderWidth:2,yAxisID:"price"},
      {type:"bar",label:"Price deviation (%)",data:points.map(function (p) { return p.deviation_percent*100; }),backgroundColor:"rgba(239,83,80,.5)",borderColor:"#ef5350",borderWidth:1,yAxisID:"deviation"}
    ]},
    options:chartTheme({
      x:{ticks:{maxTicksLimit:8}},
      price:{type:"linear",position:"left",title:{display:true,text:"Price (INR)"}},
      deviation:{type:"linear",position:"right",title:{display:true,text:"Actual - predicted (%)"},
        grid:{drawOnChartArea:false},ticks:{callback:function (v) { return v+"%"; }}}
    })
  });
}

async function analyze() {
  var button=byId("analyzeButton");
  button.disabled=true;
  byId("downloadButton").disabled=true;
  var universe="nifty500";
  var pageSize=25;
  setStatus("Loading adjusted prices for NIFTY 500 page " + currentPage + "…");
  byId("resultsBody").innerHTML='<tr><td colspan="24" class="empty-state">Downloading and analyzing NSE prices…</td></tr>';
  try {
    var period=byId("period").value;
    var rate=inputNumber("riskFree",7.2,-10,30)/100;
    var response=await fetch("/api/screen?period="+encodeURIComponent(period)+
      "&risk_free_rate="+encodeURIComponent(rate)+"&universe="+encodeURIComponent(universe)+
      "&page="+currentPage+"&page_size="+pageSize,{headers:{Accept:"application/json"}});
    var payload=await response.json();
    if (!response.ok) throw new Error(payload.error||("Request failed ("+response.status+")"));
    currentPage=payload.page||currentPage;
    renderScreen(payload);
  } catch (error) {
    setStatus("Screen failed: "+error.message);
    byId("resultsBody").innerHTML='<tr><td colspan="24" class="empty-state">'+escapeHtml(error.message)+'</td></tr>';
  } finally {
    button.disabled=false;
  }
}

async function analyzeOther() {
  var button=byId("otherAnalyzeButton");
  button.disabled=true;
  byId("otherDownloadButton").disabled=true;
  byId("otherRunStatus").textContent="Loading stocks outside NIFTY 500, page "+otherCurrentPage+"…";
  byId("otherResultsBody").innerHTML='<tr><td colspan="10" class="empty-state">Loading other NSE prices…</td></tr>';
  try {
    var period=byId("period").value;
    var rate=inputNumber("riskFree",7.2,-10,30)/100;
    var response=await fetch("/api/screen?period="+encodeURIComponent(period)+
      "&risk_free_rate="+encodeURIComponent(rate)+"&universe=nse_other&page="+otherCurrentPage+
      "&page_size=25",{headers:{Accept:"application/json"}});
    var payload=await response.json();
    if(!response.ok) throw new Error(payload.error||("Request failed ("+response.status+")"));
    otherCurrentPage=payload.page||otherCurrentPage;
    renderOtherScreen(payload);
  }catch(error){
    byId("otherRunStatus").textContent="Could not load other NSE stocks: "+error.message;
    byId("otherResultsBody").innerHTML='<tr><td colspan="10" class="empty-state">'+escapeHtml(error.message)+'</td></tr>';
  }finally{button.disabled=false;}
}

function downloadCsvFor(payload, filteredStocks, filenamePrefix) {
  var stocks=filteredStocks;
  if (!payload || !stocks.length) return;
  var columns=[
    ["ticker","Ticker"],["status","Status"],["history_quality","History quality"],
    ["observations","Daily observations"],["prediction","Prediction"],
    ["current_price","Current price INR"],["forecast_return","Predicted 1M return"],
    ["forecast_price","Predicted price INR"],["forecast_lower_price","90% lower INR"],
    ["forecast_upper_price","90% upper INR"],["cagr","CAGR"],
    ["expected_return","Shrunk annual return"],["return_signal_weight","Return signal weight"],
    ["validation_mae_return","Walk-forward return MAE"],
    ["validation_mae_price","Walk-forward price MAE INR"],["validation_count","Validation windows"],
    ["volatility","EWMA volatility"],["historical_volatility","Historical volatility"],
    ["var95_1m","Historical VaR 95% 1M"],["cvar95_1m","Historical CVaR 95% 1M"],
    ["worst_1m_loss","Worst historical 1M loss"],["beta","Beta"],
    ["max_drawdown","Max drawdown"],["sharpe","Sharpe"],["sortino","Sortino"],
    ["jensen_alpha","CAPM alpha"],["r_squared","CAPM R-squared"]
  ];
  var quote=function (v) { return '"'+String(v===null||v===undefined?"":v).replace(/"/g,'""')+'"'; };
  var lines=[columns.map(function (c) { return quote(c[1]); }).join(",")];
  stocks.forEach(function (stock) {
    lines.push(columns.map(function (c) { return quote(stock[c[0]]); }).join(","));
  });
  var blob=new Blob([lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
  var link=document.createElement("a");
  link.href=URL.createObjectURL(blob);
  link.download="finpro_"+(filenamePrefix||payload.universe||"nse")+"_page_"+(payload.page||1)+"_filtered_"+payload.period+".csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

function downloadCsv() { downloadCsvFor(lastPayload,getFilteredStocks(),"nifty500"); }
function downloadOtherCsv() { downloadCsvFor(otherPayload,getFilteredStocksFor(otherPayload,"other"),"nse_other"); }

byId("analyzeButton").addEventListener("click",analyze);
byId("downloadButton").addEventListener("click",downloadCsv);
byId("previousPageButton").addEventListener("click",function () { currentPage=Math.max(1,currentPage-1); analyze(); });
byId("nextPageButton").addEventListener("click",function () { currentPage+=1; analyze(); });
[
  "filterInput","minPriceFilter","maxPriceFilter","minReturnFilter","maxReturnFilter",
  "directionFilter","qualityFilter","maxVolFilter"
].forEach(function (id) {
  byId(id).addEventListener("input",applyFilters);
  byId(id).addEventListener("change",applyFilters);
});
byId("clearFiltersButton").addEventListener("click",function () {
  ["filterInput","minPriceFilter","maxPriceFilter","minReturnFilter","maxReturnFilter","maxVolFilter"]
    .forEach(function (id) { byId(id).value=""; });
  byId("directionFilter").value="";
  byId("qualityFilter").value="";
  applyFilters();
});

byId("otherAnalyzeButton").addEventListener("click",analyzeOther);
byId("otherDownloadButton").addEventListener("click",downloadOtherCsv);
byId("otherPreviousPageButton").addEventListener("click",function(){otherCurrentPage=Math.max(1,otherCurrentPage-1);analyzeOther();});
byId("otherNextPageButton").addEventListener("click",function(){otherCurrentPage+=1;analyzeOther();});
[
  "otherFilterInput","otherMinPriceFilter","otherMaxPriceFilter","otherMinReturnFilter",
  "otherMaxReturnFilter","otherDirectionFilter","otherQualityFilter","otherMaxVolFilter"
].forEach(function(id){byId(id).addEventListener("input",applyOtherFilters);byId(id).addEventListener("change",applyOtherFilters);});
byId("otherClearFiltersButton").addEventListener("click",function(){
  ["otherFilterInput","otherMinPriceFilter","otherMaxPriceFilter","otherMinReturnFilter","otherMaxReturnFilter","otherMaxVolFilter"]
    .forEach(function(id){byId(id).value="";});
  byId("otherDirectionFilter").value="";
  byId("otherQualityFilter").value="";
  applyOtherFilters();
});

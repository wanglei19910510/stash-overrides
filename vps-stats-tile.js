/**
 * Stash Tile Script: VPS 流量与到期监控 (适配 vps-stats.internal)
 * 支持直接解析页面 HTML 或自动探测页面内的 fetch JSON 接口
 */

(function () {
  const DEFAULT_URL = "http://vps-stats.internal";
  const DEFAULT_TITLE = "USAVPS 流量";

  function parseArgs(raw) {
    const out = {};
    if (typeof raw === "object" && raw !== null) {
      return Object.assign(out, raw);
    }
    if (typeof raw !== "string" || !raw) return out;
    for (const part of raw.split("&")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const k = decodeURIComponent(part.slice(0, idx).trim());
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      if (v && !v.includes("${args.")) out[k] = v;
    }
    return out;
  }

  const args = parseArgs(typeof $argument !== "undefined" ? $argument : "");
  const baseUrl = (args.url || DEFAULT_URL).replace(/\/+$/, "");
  const tileTitle = args.title || DEFAULT_TITLE;
  const expireDate = (args.expire || "").trim();

  function formatGBFromBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n)) return null;
    if (n >= 1024 * 1024 * 1024 * 1024) {
      return (n / (1024 * 1024 * 1024 * 1024)).toFixed(2) + " TB";
    }
    if (n >= 1024 * 1024 * 1024) {
      return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    }
    if (n >= 1024 * 1024) {
      return (n / (1024 * 1024)).toFixed(2) + " MB";
    }
    return n.toFixed(0) + " B";
  }

  function formatSize(val, keyHint) {
    if (val === undefined || val === null || val === "") return null;
    if (typeof val === "string") {
      const s = val.trim();
      if (/[KMGT]?B$/i.test(s)) return s;
      const num = Number(s);
      if (Number.isFinite(num)) return formatSize(num, keyHint);
      return s;
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      const hint = String(keyHint || "").toLowerCase();
      if (hint.includes("byte") || val > 10000000) {
        return formatGBFromBytes(val);
      }
      if (hint.includes("mb")) {
        return val >= 1024 ? (val / 1024).toFixed(2) + " GB" : val.toFixed(2) + " MB";
      }
      return (Number.isInteger(val) ? String(val) : val.toFixed(2)) + " GB";
    }
    return null;
  }

  function toGBNumber(str) {
    if (typeof str === "number") return str > 10000000 ? str / (1024 * 1024 * 1024) : str;
    if (typeof str !== "string") return NaN;
    const m = str.match(/([\d.]+)\s*(TB|GB|MB|KB|B)?/i);
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    const unit = (m[2] || "GB").toUpperCase();
    if (unit === "TB") return n * 1024;
    if (unit === "GB") return n;
    if (unit === "MB") return n / 1024;
    if (unit === "KB") return n / (1024 * 1024);
    return n / (1024 * 1024 * 1024);
  }

  function calcDaysLeft(dateStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.ceil((target.getTime() - today.getTime()) / 86400000);
  }

  function pickColor(percent) {
    if (!Number.isFinite(percent)) return "#2E7D32";
    if (percent >= 90) return "#D32F2F";
    if (percent >= 70) return "#E67E22";
    return "#2E7D32";
  }

  function stripTags(html) {
    return String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&middot;|&#183;/gi, "·")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseFromHtml(html) {
    const text = stripTags(html);
    const totalM = text.match(/总额\s*([\d.]+\s*[KMGT]?B)/i);
    const usedM =
      text.match(/已用\s*([\d.]+\s*[KMGT]?B)\s*[（(]\s*([\d.]+)%\s*[)）]/i) ||
      text.match(/本周期已用\s*([\d.]+\s*[KMGT]?B)/i);
    const remainM = text.match(/本周期剩余额度(?:\s*[（(][^）)]*[）)])?\s*([\d.]+\s*[KMGT]?B)/i);
    const todayM = text.match(/今日流量\s*([\d.]+\s*[KMGT]?B)/i);
    const resetM = text.match(/距\s*(\d{4}-\d{2}-\d{2})\s*重置还有\s*(\d+)\s*天/);

    if (!usedM && !remainM) return null;

    const used = usedM ? usedM[1] : null;
    const percent = usedM && usedM[2] ? parseFloat(usedM[2]) : NaN;
    const total = totalM ? totalM[1] : null;
    const remain = remainM ? remainM[1] : null;
    const today = todayM ? todayM[1] : null;
    const resetDate = resetM ? resetM[1] : null;
    const resetDays = resetM ? Number(resetM[2]) : (resetDate ? calcDaysLeft(resetDate) : null);

    return { used, total, remain, percent, today, resetDate, resetDays };
  }

  function pickKey(obj, candidates) {
    if (!obj || typeof obj !== "object") return { val: undefined, key: "" };
    const lowerMap = {};
    for (const k of Object.keys(obj)) {
      lowerMap[k.toLowerCase()] = k;
    }
    for (const c of candidates) {
      const actual = lowerMap[c.toLowerCase()];
      if (actual !== undefined && obj[actual] !== undefined && obj[actual] !== null) {
        return { val: obj[actual], key: actual };
      }
    }
    return { val: undefined, key: "" };
  }

  function parseFromJson(raw) {
    let data;
    try {
      data = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (_) {
      return null;
    }
    if (!data || typeof data !== "object") return null;
    const root = (data.data && typeof data.data === "object" && !Array.isArray(data.data))
      ? data.data
      : (data.stats && typeof data.stats === "object" ? data.stats : data);

    const usedK = pickKey(root, [
      "cycle_used_bytes", "cycle_used_gb", "cycle_used", "cycleUsed",
      "period_used_bytes", "period_used_gb", "period_used",
      "month_used_bytes", "month_used_gb", "month_used",
      "used_bytes", "used_gb", "used", "total_used"
    ]);
    const totalK = pickKey(root, [
      "quota_bytes", "quota_gb", "quota", "limit_bytes", "limit_gb", "limit",
      "total_bytes", "total_gb", "total", "allowance_gb", "allowance"
    ]);
    const remainK = pickKey(root, [
      "remaining_bytes", "remaining_gb", "remaining",
      "remain_bytes", "remain_gb", "remain", "left_bytes", "left_gb", "left"
    ]);
    const todayK = pickKey(root, [
      "today_bytes", "today_gb", "today", "today_used", "todayUsed", "daily_used"
    ]);
    const pctK = pickKey(root, ["used_percent", "usedPercent", "percent", "usage_percent", "pct"]);
    const resetDateK = pickKey(root, [
      "reset_date", "resetDate", "next_reset", "nextReset", "cycle_end", "cycleEnd", "reset_at", "resetAt"
    ]);
    const resetDaysK = pickKey(root, ["days_left", "daysLeft", "days_until_reset", "daysUntilReset", "reset_days", "remaining_days"]);

    let used = formatSize(usedK.val, usedK.key);
    let total = formatSize(totalK.val, totalK.key);
    let remain = formatSize(remainK.val, remainK.key);
    let today = formatSize(todayK.val, todayK.key);

    // Fallback: extract today from daily/history array if present
    if (!today) {
      const histK = pickKey(root, ["daily", "days", "history", "recent", "records"]);
      if (Array.isArray(histK.val) && histK.val.length > 0) {
        const first = histK.val[0];
        if (first && typeof first === "object") {
          const dVal = pickKey(first, ["bytes", "total_bytes", "gb", "used_bytes", "used_gb", "used", "total", "traffic"]);
          today = formatSize(dVal.val, dVal.key);
        }
      }
    }

    if (!used && !remain) return null;

    let percent = pctK.val !== undefined ? parseFloat(String(pctK.val).replace("%", "")) : NaN;
    const usedGB = toGBNumber(used);
    const totalGB = toGBNumber(total);
    const remainGB = toGBNumber(remain);

    if (!remain && Number.isFinite(totalGB) && Number.isFinite(usedGB)) {
      remain = Math.max(0, totalGB - usedGB).toFixed(2) + " GB";
    }
    if (!used && Number.isFinite(totalGB) && Number.isFinite(remainGB)) {
      used = Math.max(0, totalGB - remainGB).toFixed(2) + " GB";
    }
    if (!Number.isFinite(percent) && Number.isFinite(usedGB) && Number.isFinite(totalGB) && totalGB > 0) {
      percent = (usedGB / totalGB) * 100;
    }

    let resetDate = resetDateK.val ? String(resetDateK.val).slice(0, 10) : null;
    let resetDays = resetDaysK.val !== undefined ? Number(resetDaysK.val) : (resetDate ? calcDaysLeft(resetDate) : null);

    return { used, total, remain, percent, today, resetDate, resetDays };
  }

  function extractFetchUrls(html) {
    const urls = [];
    const seen = new Set();
    const re = /fetch\s*\(\s*['"`]([^'"`]+)['"`]/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      let u = m[1].trim();
      if (!u || u.startsWith("data:")) continue;
      if (!/^https?:\/\//i.test(u)) {
        u = baseUrl + (u.startsWith("/") ? u : "/" + u);
      }
      if (!seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    }
    for (const p of ["/api/stats", "/api/traffic", "/api/status", "/stats.json", "/data.json", "/api"]) {
      const u = baseUrl + p;
      if (!seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    }
    return urls;
  }

  function finish(info) {
    const lines = [];
    const pctStr = Number.isFinite(info.percent) ? ` (${info.percent.toFixed(1)}%)` : "";
    if (info.used && info.total) {
      lines.push(`已用: ${info.used} / ${info.total}${pctStr}`);
    } else if (info.used) {
      lines.push(`已用: ${info.used}${pctStr}`);
    }

    const line2Parts = [];
    if (info.remain) line2Parts.push(`剩余: ${info.remain}`);
    if (info.today) line2Parts.push(`今日: ${info.today}`);
    if (line2Parts.length) lines.push(line2Parts.join(" · "));

    if (info.resetDate) {
      const dText = Number.isFinite(info.resetDays) ? ` (剩${info.resetDays}天)` : "";
      lines.push(`重置: ${info.resetDate}${dText}`);
    }

    if (expireDate) {
      const expDays = calcDaysLeft(expireDate);
      const eText = Number.isFinite(expDays)
        ? (expDays >= 0 ? ` (剩${expDays}天)` : ` (已过期${-expDays}天)`)
        : "";
      lines.push(`到期: ${expireDate}${eText}`);
    }

    $done({
      title: tileTitle,
      content: lines.join("\n"),
      icon: "server.rack",
      backgroundColor: pickColor(info.percent),
      url: baseUrl
    });
  }

  function fail(msg) {
    $done({
      title: tileTitle,
      content: msg,
      icon: "exclamationmark.triangle.fill",
      backgroundColor: "#757575",
      url: baseUrl
    });
  }

  function tryApiList(urls, idx) {
    if (idx >= urls.length) {
      return fail("已连上页面，但未识别到流量数据格式");
    }
    $httpClient.get({ url: urls[idx], timeout: 8 }, (err, resp, body) => {
      if (!err && resp && (resp.status === 200 || resp.statusCode === 200) && body) {
        const info = parseFromJson(body);
        if (info) return finish(info);
      }
      tryApiList(urls, idx + 1);
    });
  }

  $httpClient.get({ url: baseUrl, timeout: 8 }, (err, resp, body) => {
    if (err || !body) {
      return fail(`无法连接 ${baseUrl}\n请确认已开启 VPS 代理`);
    }
    // 1. Direct JSON response
    const fromJson = parseFromJson(body);
    if (fromJson) return finish(fromJson);

    // 2. Server-side rendered HTML
    const fromHtml = parseFromHtml(body);
    if (fromHtml) return finish(fromHtml);

    // 3. Client-side SPA: extract fetch() endpoints from HTML and query JSON
    const candidates = extractFetchUrls(body);
    tryApiList(candidates, 0);
  });
})();

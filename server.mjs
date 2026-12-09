// 卡密核销系统 - 后端 (Node.js, 零依赖)
// 启动: node server.mjs  (默认 http://localhost:3000)
// 数据文件: ./data.json (卡片、核销记录、平台累计金额、管理员密码)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

export const AMOUNTS = [2, 20, 100, 300, 500, 1000, 3000, 5000, 10000, 15000, 20000, 25000, 30000, 50000, 100000];
export const NORMAL_AMOUNTS = [2, 20, 100, 300, 500, 1000, 3000, 5000, 10000, 15000, 20000, 25000]; // 普通区
export const VIP_AMOUNTS = [30000, 50000, 100000]; // 高级区
// 100$ 及以上: 分 4 次核销, 每次到账 24% (4 次共 96%), 每天只能核销 1 次 (每天 0 点刷新, 按卡算)
// 20$ 及以下: 一次性核销完毕, 扣 4% 手续费, 实到 96%
const INSTALLMENTS = 4;
const INSTALLMENT_RATE = 0.24;
// 每天 0 点刷新 (北京时间): 下一个 0 点的时间戳
const nextShanghaiMidnight = () => {
  const [y, m, d] = todayStr(Date.now()).split('/').map(Number);
  return Date.UTC(y, m - 1, d + 1, 0, 0, 0) - 8 * 3600 * 1000;
};

// ---------- 数据 ----------
function defaultData() {
  return {
    total: 8642150.00,          // 平台累计核销金额 (美元)
    adminPassword: 'admin888',  // 后台密码, 可在 data.json 里改
    cards: [],                  // {id,no,code,amount,status,redeemedCount,creditedTotal,createdAt}
    records: [],                // {id,cardNo,amount,installment,credited,at,username}
    feed: [],                   // 首页动态: {cardNoMasked,amount,credited,at}
    users: [],                  // {id,username,pwHash,pwSalt,fundHash,fundSalt,inviteCode,invitedBy,balance,totalRedeemed,walletAddress,createdAt}
    withdrawals: [],            // {id,username,amount,address,status,at,completedAt}
  };
}

let data;
try {
  data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  data.users ||= [];
  data.withdrawals ||= [];
  data.records.forEach((r) => { r.username ||= ''; });
  data.cards.forEach((c) => { c.lastRedeemedAt ||= 0; });
} catch {
  data = defaultData();
  // 种子动态: 最近一小时内的模拟核销, 让首页一打开就有内容
  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    const amt = AMOUNTS[Math.floor(Math.random() * AMOUNTS.length)];
    data.feed.push({
      cardNoMasked: maskNo(randomCardNo()),
      amount: amt,
      credited: amt <= 20 ? Math.round(amt * 0.96 * 100) / 100 : Math.round(amt * INSTALLMENT_RATE * 100) / 100,
      at: now - Math.floor(Math.random() * 3600) * 1000,
    });
  }
  data.feed.sort((a, b) => b.at - a.at);
  save();
}

// 管理员账号: 用户名 admin, 密码取 data.adminPassword (默认 admin888, 改 data.json 后重启即生效)
// 只有管理员账号能看到后台; 普通注册用户看不到后台入口, 也进不去 /admin.html
data.adminPassword ||= 'admin888';
data.users.forEach((u) => { u.isAdmin ||= false; u.banned ||= false; u.isAgent ||= false; u.commissionTotal ||= 0; });
let adminUser = data.users.find((u) => u.username === 'admin');
if (!adminUser) {
  const salt = newSalt();
  const fundSalt = newSalt();
  adminUser = {
    id: crypto.randomUUID(), username: 'admin',
    pwHash: hashPw(data.adminPassword, salt), pwSalt: salt,
    fundHash: hashPw('666666', fundSalt), fundSalt,
    inviteCode: newInviteCode(), invitedBy: '',
    balance: 0, totalRedeemed: 0, walletAddress: '', createdAt: Date.now(), isAdmin: true, banned: false, isAgent: false, commissionTotal: 0,
  };
  data.users.push(adminUser);
  save();
} else {
  if (!adminUser.pwSalt) adminUser.pwSalt = newSalt();
  if (!adminUser.isAdmin || adminUser.pwHash !== hashPw(data.adminPassword, adminUser.pwSalt)) {
    adminUser.isAdmin = true;
    adminUser.pwHash = hashPw(data.adminPassword, adminUser.pwSalt);
    save();
  }
}

function save() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ---------- 平台累计金额: 每 2 秒随机增长, 平均约 10 万$/小时 ----------
// 每 2 秒加 20~90$, 均值 55$ -> 55 * 1800 = 99,000$/小时
setInterval(() => {
  data.total += 20 + Math.random() * 70;
  save();
}, 2000);

// 动态区每 45~90 秒补一条模拟核销, 保持首页一直有新动态
function scheduleFeedTick() {
  setTimeout(() => {
    const amt = AMOUNTS[Math.floor(Math.random() * AMOUNTS.length)];
    data.feed.unshift({
      cardNoMasked: maskNo(randomCardNo()),
      amount: amt,
      credited: amt <= 20 ? Math.round(amt * 0.96 * 100) / 100 : Math.round(amt * INSTALLMENT_RATE * 100) / 100,
      at: Date.now(),
    });
    data.feed = data.feed.slice(0, 30);
    save();
    scheduleFeedTick();
  }, 45000 + Math.random() * 45000);
}
scheduleFeedTick();

// ---------- 工具 ----------
function randomCardNo() {
  // 卡号: SW-XXXX-XXXX-XXXX (数字)
  const g = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
  return `SW-${g()}-${g()}-${g()}`;
}
function randomCardCode() {
  // 卡密: 16 位大写字母+数字, 每 4 位一组
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I O 0 1
  let s = '';
  for (let i = 0; i < 16; i++) s += chars[crypto.randomInt(0, chars.length)];
  return s.match(/.{1,4}/g).join('-');
}
function maskNo(no) {
  const d = no.replace(/[^0-9A-Z]/gi, '');
  return d.slice(0, 4) + ' **** **** ' + d.slice(-4);
}
function norm(s) {
  return String(s || '').toUpperCase().replace(/[\s-]/g, '');
}
function money(n) {
  return Math.round(n * 100) / 100;
}
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => (buf += c));
    req.on('end', () => {
      try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); }
    });
  });
}

const tokens = new Map(); // token -> { exp, userId } (用户登录 token)
const USER_TOKEN_TTL = 30 * 24 * 3600 * 1000;

// ---------- 密码 (加盐 SHA-256, 不存明文) ----------
function hashPw(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
}
function newSalt() { return crypto.randomBytes(16).toString('hex'); }
function newInviteCode() {
  const used = new Set(data.users.map((u) => u.inviteCode));
  let code;
  do { code = String(crypto.randomInt(100000, 1000000)); } while (used.has(code));
  return code;
}
function userFromToken(req) {
  const t = req.headers['x-user-token'] || '';
  const s = tokens.get(t);
  if (!s || !s.userId || s.exp < Date.now()) return null;
  return data.users.find((u) => u.id === s.userId) || null;
}
function todayStr(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
}

// ---------- 后端提示信息中英文 ----------
// 语言: 优先请求头 x-lang, 其次 JSON body 的 lang 字段, 都没有默认 zh
const MSG = {
  loginFirstRedeem: { zh: '请先登录后再核销', en: 'Please log in first, then redeem' },
  loginFirst: { zh: '请先登录', en: 'Please log in first' },
  loginAdminFirst: { zh: '请先登录后台', en: 'Please log in to the admin panel first' },
  banned: { zh: '此账号已被封禁，请联系客服@Aurejayz', en: 'This account is banned. Please contact customer service @Aurejayz' },
  amountNotInTiers: { zh: '金额不在核销档位内', en: 'Amount is not in the redemption tiers' },
  cardNotFound: { zh: '卡号不存在, 请检查后重试', en: 'Card number not found. Please check and try again' },
  wrongCardCode: { zh: '卡密错误, 请检查后重试', en: 'Wrong card code. Please check and try again' },
  wrongTier: { zh: '该卡面额为 {amount}, 请选择 {amount} 档位核销', en: 'This card is {amount}. Please select the {amount} tier' },
  cardUsedUp: { zh: '该卡已核销完毕, 无法再次核销', en: 'This card has been fully redeemed and cannot be redeemed again' },
  redeemedToday: { zh: '该卡今日已核销, 明天 0 点后可再次核销', en: 'This card has already been redeemed today. You can redeem it again after 00:00 tomorrow' },
  redeemOnce: { zh: '一次性核销完毕', en: 'Redeemed in one go' },
  redeemNth: { zh: '第 {n} / {total} 次核销', en: 'Redemption {n} of {total}' },
  noteSplit: { zh: '每次核销 25%, 扣 4% 手续费, 实到 24%, 4 次共到账 96%', en: 'Each redemption is 25%, minus a 4% fee, net 24%; 4 redemptions total 96%' },
  noteOnce: { zh: '扣 4% 手续费, 实到 96%', en: '4% fee deducted, net 96% received' },
  usernameFormat: { zh: '用户名 3-20 位, 字母/数字/下划线/中文', en: 'Username must be 3-20 characters: letters, numbers, underscore or Chinese characters' },
  passwordTooShort: { zh: '密码至少 6 位', en: 'Password must be at least 6 characters' },
  usernameReserved: { zh: '该用户名不可注册', en: 'This username cannot be registered' },
  usernameTaken: { zh: '用户名已被注册', en: 'This username is already taken' },
  inviteNotFound: { zh: '邀请码不存在', en: 'Invite code does not exist' },
  wrongLogin: { zh: '用户名或密码错误', en: 'Wrong username or password' },
  badWalletAddr: { zh: '钱包地址格式不对, 应为 TRC20 地址 (T 开头, 33-34 位)', en: 'Invalid wallet address. It should be a TRC20 address (starts with T, 33-34 characters)' },
  wrongOldFundPw: { zh: '旧资金密码错误 (默认 666666)', en: 'Wrong old fund password (default is 666666)' },
  newFundPwFormat: { zh: '新资金密码至少 6 位数字', en: 'New fund password must be at least 6 digits' },
  wrongFundPw: { zh: '资金密码错误', en: 'Wrong fund password' },
  bindWalletFirst: { zh: '请先绑定钱包地址', en: 'Please bind a wallet address first' },
  enterAmount: { zh: '请输入提现金额', en: 'Please enter a withdrawal amount' },
  minWithdrawal: { zh: '最低提现金额为 20U', en: 'Minimum withdrawal amount is 20 USDT' },
  insufficientBalance: { zh: '余额不足', en: 'Insufficient balance' },
  withdrawOncePerDay: { zh: '每天只能提现一次, 今天已提过', en: 'You can only withdraw once a day. You have already withdrawn today' },
  withdrawSubmitted: { zh: '提现申请已提交, 24 小时内到账', en: 'Withdrawal request submitted. It will arrive within 24 hours' },
  userNotFound: { zh: '用户不存在', en: 'User not found' },
  cannotBanAdmin: { zh: '不能封禁管理员账号', en: 'The admin account cannot be banned' },
  withdrawalNotFound: { zh: '找不到该提现申请', en: 'Withdrawal request not found' },
};
function langOf(req, body) {
  const h = String(req.headers['x-lang'] || '').toLowerCase();
  if (h === 'en' || h === 'zh') return h;
  if (body && typeof body.lang === 'string') {
    const b = body.lang.toLowerCase();
    if (b === 'en' || b === 'zh') return b;
  }
  return 'zh';
}
function msg(lang, key, params) {
  const e = MSG[key];
  let str = (e && (e[lang] || e.zh)) || key;
  if (params) str = str.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? params[k] : m));
  return str;
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  // 后台鉴权: 只有管理员账号 (isAdmin) 能进后台 (必须放在所有用到它的路由前面)
  const authed = () => {
    const user = userFromToken(req);
    return !!(user && user.isAdmin);
  };

  // 静态文件
  if (req.method === 'GET' && (p === '/' || p.endsWith('.html') || p.endsWith('.css') || p.endsWith('.js'))) {
    const file = p === '/' ? 'index.html' : p.slice(1);
    const fp = path.join(PUBLIC_DIR, file);
    if (!fp.startsWith(PUBLIC_DIR) || !fs.existsSync(fp)) {
      res.writeHead(404); return res.end('Not found');
    }
    const type = fp.endsWith('.css') ? 'text/css' : fp.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type });
    return fs.createReadStream(fp).pipe(res);
  }

  // 首页数据: 平台累计 + 每小时速率 + 最近动态
  if (req.method === 'GET' && p === '/api/stats') {
    return sendJson(res, 200, {
      total: money(data.total),
      ratePerHour: 100000,
      feed: data.feed.slice(0, 12),
      redeemedCards: data.cards.filter((c) => c.status !== 'unused').length,
      totalCards: data.cards.length,
    });
  }

  // 核销 (需登录, 到账进用户钱包余额)
  if (req.method === 'POST' && p === '/api/redeem') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const user = userFromToken(req) || (body.token ? (() => { const s = tokens.get(body.token); return s && s.userId && s.exp > Date.now() ? data.users.find((u) => u.id === s.userId) : null; })() : null);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirstRedeem') });
    if (user.banned) return sendJson(res, 403, { ok: false, error: msg(lang, 'banned') });
    const { no, code, amount } = body;
    const amt = Number(amount);
    if (!AMOUNTS.includes(amt)) return sendJson(res, 400, { ok: false, error: msg(lang, 'amountNotInTiers') });
    const card = data.cards.find((c) => norm(c.no) === norm(no));
    if (!card) return sendJson(res, 404, { ok: false, error: msg(lang, 'cardNotFound') });
    if (norm(card.code) !== norm(code)) return sendJson(res, 400, { ok: false, error: msg(lang, 'wrongCardCode') });
    if (card.amount !== amt) return sendJson(res, 400, { ok: false, error: msg(lang, 'wrongTier', { amount: card.amount }) });
    if (card.status === 'used') return sendJson(res, 400, { ok: false, error: msg(lang, 'cardUsedUp') });
    // 100$ 以上: 同一张卡每天只能核销一次, 每天 0 点刷新
    if (amt >= 100 && card.lastRedeemedAt && todayStr(card.lastRedeemedAt) === todayStr(Date.now())) {
      return sendJson(res, 400, {
        ok: false,
        error: msg(lang, 'redeemedToday'),
        nextAvailableAt: nextShanghaiMidnight(),
      });
    }

    let credited, gross, installment, installmentLabel;
    if (amt <= 20) {
      credited = money(amt * 0.96); // 一次性核销完毕, 扣 4% 手续费, 实到 96%
      gross = amt;
      installment = 1;
      installmentLabel = msg(lang, 'redeemOnce');
      card.status = 'used';
      card.redeemedCount = 1;
    } else {
      credited = money(amt * INSTALLMENT_RATE);
      gross = money(amt * 0.25); // 每期核销毛金额 = 面额的 25%
      installment = card.redeemedCount + 1;
      installmentLabel = msg(lang, 'redeemNth', { n: installment, total: INSTALLMENTS });
      card.redeemedCount = installment;
      card.status = installment >= INSTALLMENTS ? 'used' : 'partial';
    }
    card.creditedTotal = money((card.creditedTotal || 0) + credited);
    card.lastRedeemedAt = Date.now();
    data.total = money(data.total + credited);
    // 到账进用户钱包余额
    user.balance = money(user.balance + credited);
    user.totalRedeemed = money(user.totalRedeemed + credited);
    // 代理分成: 代理和平台平分 4% 手续费 (各拿 2%): 邀请人是代理时, 拿被邀请客户每次核销毛金额的 2%, 直接进代理钱包余额 (可提现)
    if (user.invitedBy) {
      const agent = data.users.find((u) => u.username === user.invitedBy);
      if (agent && agent.isAgent) {
        const commission = money(gross * 0.02);
        agent.commissionTotal = money((agent.commissionTotal || 0) + commission);
        agent.balance = money(agent.balance + commission);
      }
    }
    const rec = { id: crypto.randomUUID(), cardNo: card.no, amount: amt, installment, credited, at: Date.now(), username: user.username };
    data.records.unshift(rec);
    data.feed.unshift({ cardNoMasked: maskNo(card.no), amount: amt, credited, at: Date.now() });
    data.feed = data.feed.slice(0, 30);
    save();

    return sendJson(res, 200, {
      ok: true,
      amount: amt,
      credited,
      installment,
      installmentLabel,
      totalCredited: card.creditedTotal,
      totalCreditedPct: money((card.creditedTotal / amt) * 100),
      remainingInstallments: card.status === 'used' ? 0 : INSTALLMENTS - card.redeemedCount,
      finished: card.status === 'used',
      balance: user.balance,
      nextAvailableAt: card.status === 'used' ? null : nextShanghaiMidnight(),
      // 100$ 以上 4 次共到账 96%: 每次核销面额的 25%, 扣 4% 手续费, 实到 24% (与 superwin 规则一致, 用户 2026-12-07 拍板剩 4% 当手续费)
      note: amt >= 100 ? msg(lang, 'noteSplit') : msg(lang, 'noteOnce'),
    });
  }

  // ---------- 用户账号 ----------
  // 注册
  if (req.method === 'POST' && p === '/api/auth/register') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const { username, password, inviteCode } = body;
    const name = String(username || '').trim();
    if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{3,20}$/.test(name)) return sendJson(res, 400, { ok: false, error: msg(lang, 'usernameFormat') });
    if (!password || password.length < 6) return sendJson(res, 400, { ok: false, error: msg(lang, 'passwordTooShort') });
    if (name.toLowerCase() === 'admin') return sendJson(res, 400, { ok: false, error: msg(lang, 'usernameReserved') });
    if (data.users.some((u) => u.username.toLowerCase() === name.toLowerCase())) return sendJson(res, 400, { ok: false, error: msg(lang, 'usernameTaken') });
    let inviter = null;
    if (inviteCode) {
      inviter = data.users.find((u) => u.inviteCode === String(inviteCode).trim());
      if (!inviter) return sendJson(res, 400, { ok: false, error: msg(lang, 'inviteNotFound') });
    }
    const salt = newSalt();
    const fundSalt = newSalt();
    const user = {
      id: crypto.randomUUID(), username: name,
      pwHash: hashPw(password, salt), pwSalt: salt,
      fundHash: hashPw('666666', fundSalt), fundSalt, // 资金密码默认 666666
      inviteCode: newInviteCode(), invitedBy: inviter ? inviter.username : '', isAdmin: false, banned: false, isAgent: false, commissionTotal: 0,
      balance: 0, totalRedeemed: 0, walletAddress: '', createdAt: Date.now(),
    };
    data.users.push(user);
    save();
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { exp: Date.now() + USER_TOKEN_TTL, userId: user.id });
    return sendJson(res, 200, { ok: true, token, username: name, inviteCode: user.inviteCode, isAdmin: false });
  }

  // 登录
  if (req.method === 'POST' && p === '/api/auth/login') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const { username, password } = body;
    const user = data.users.find((u) => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
    if (!user || hashPw(password || '', user.pwSalt) !== user.pwHash) return sendJson(res, 401, { ok: false, error: msg(lang, 'wrongLogin') });
    if (user.banned) return sendJson(res, 401, { ok: false, error: msg(lang, 'banned') });
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { exp: Date.now() + USER_TOKEN_TTL, userId: user.id });
    return sendJson(res, 200, { ok: true, token, username: user.username, isAdmin: !!user.isAdmin });
  }

  // 我的信息
  if (req.method === 'GET' && p === '/api/me') {
    const lang = langOf(req);
    const user = userFromToken(req);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirst') });
    if (user.banned) return sendJson(res, 403, { ok: false, error: msg(lang, 'banned') });
    return sendJson(res, 200, {
      ok: true,
      username: user.username,
      isAdmin: !!user.isAdmin,
      inviteCode: user.inviteCode,
      invitedBy: user.invitedBy,
      invitedCount: data.users.filter((u) => u.invitedBy === user.username).length,
      balance: user.balance,
      totalRedeemed: user.totalRedeemed,
      commissionTotal: money(user.commissionTotal || 0),
      walletAddress: user.walletAddress,
      totalWithdrawn: money(data.withdrawals.filter((w) => w.username === user.username && w.status === 'completed').reduce((s, w) => s + w.amount, 0)),
    });
  }

  // 绑定 / 修改钱包地址 (TRC20)
  if (req.method === 'POST' && p === '/api/me/wallet') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const user = userFromToken(req);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirst') });
    const { address } = body;
    const addr = String(address || '').trim();
    // TRC20 地址: T 开头, 33-34 位 base58 (标准是 34 位; superwin 上显示的那串是 33 位, 也放行, 用户自己核对)
    if (!/^T[1-9A-HJ-NP-Za-km-z]{32,33}$/.test(addr)) return sendJson(res, 400, { ok: false, error: msg(lang, 'badWalletAddr') });
    user.walletAddress = addr;
    save();
    return sendJson(res, 200, { ok: true, walletAddress: addr });
  }

  // 修改资金密码
  if (req.method === 'POST' && p === '/api/me/fund-password') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const user = userFromToken(req);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirst') });
    const { oldPassword, newPassword } = body;
    if (hashPw(oldPassword || '', user.fundSalt) !== user.fundHash) return sendJson(res, 400, { ok: false, error: msg(lang, 'wrongOldFundPw') });
    if (!newPassword || newPassword.length < 6 || !/^\d{6,}$/.test(newPassword)) return sendJson(res, 400, { ok: false, error: msg(lang, 'newFundPwFormat') });
    user.fundSalt = newSalt();
    user.fundHash = hashPw(newPassword, user.fundSalt);
    save();
    return sendJson(res, 200, { ok: true });
  }

  // 提现: 每天只能提一次, 24 小时内到账 (后台确认后标记已到账)
  if (req.method === 'POST' && p === '/api/me/withdraw') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    const user = userFromToken(req);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirst') });
    if (user.banned) return sendJson(res, 403, { ok: false, error: msg(lang, 'banned') });
    const { amount, fundPassword } = body;
    if (hashPw(fundPassword || '', user.fundSalt) !== user.fundHash) return sendJson(res, 400, { ok: false, error: msg(lang, 'wrongFundPw') });
    if (!user.walletAddress) return sendJson(res, 400, { ok: false, error: msg(lang, 'bindWalletFirst') });
    const amt = money(Number(amount));
    if (!amt || amt <= 0) return sendJson(res, 400, { ok: false, error: msg(lang, 'enterAmount') });
    if (Number(amount) < 20) return sendJson(res, 400, { ok: false, error: msg(lang, 'minWithdrawal') });
    if (amt > user.balance) return sendJson(res, 400, { ok: false, error: msg(lang, 'insufficientBalance') });
    const today = todayStr();
    if (data.withdrawals.some((w) => w.username === user.username && todayStr(w.at) === today)) {
      return sendJson(res, 400, { ok: false, error: msg(lang, 'withdrawOncePerDay') });
    }
    user.balance = money(user.balance - amt);
    const wd = { id: crypto.randomUUID(), username: user.username, amount: amt, address: user.walletAddress, status: 'pending', at: Date.now(), completedAt: null };
    data.withdrawals.unshift(wd);
    save();
    return sendJson(res, 200, { ok: true, balance: user.balance, withdrawal: wd, note: msg(lang, 'withdrawSubmitted') });
  }

  // 我的记录: 核销记录 + 提现记录
  if (req.method === 'GET' && p === '/api/me/records') {
    const lang = langOf(req);
    const user = userFromToken(req);
    if (!user) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginFirst') });
    return sendJson(res, 200, {
      ok: true,
      redeems: data.records.filter((r) => r.username === user.username).slice(0, 100),
      withdrawals: data.withdrawals.filter((w) => w.username === user.username).slice(0, 100),
    });
  }

  // 后台: 用户列表 + 提现申请
  if (req.method === 'GET' && p === '/api/admin/users') {
    const lang = langOf(req);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    return sendJson(res, 200, {
      ok: true,
      users: data.users.map((u) => ({
        username: u.username, inviteCode: u.inviteCode, invitedBy: u.invitedBy,
        invitedCount: data.users.filter((x) => x.invitedBy === u.username).length,
        balance: u.balance, totalRedeemed: u.totalRedeemed, walletAddress: u.walletAddress, createdAt: u.createdAt, banned: !!u.banned, isAgent: !!u.isAgent, commissionTotal: money(u.commissionTotal || 0),
      })),
      withdrawals: data.withdrawals.slice(0, 100),
      pendingWithdrawals: data.withdrawals.filter((w) => w.status === 'pending').length,
    });
  }

  // 后台: 封禁 / 解封账号 (封禁后立即踢掉该账号的登录)
  if (req.method === 'POST' && p === '/api/admin/ban') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const { username, banned } = body;
    const target = data.users.find((u) => u.username === username);
    if (!target) return sendJson(res, 404, { ok: false, error: msg(lang, 'userNotFound') });
    if (target.username === 'admin') return sendJson(res, 400, { ok: false, error: msg(lang, 'cannotBanAdmin') });
    target.banned = !!banned;
    if (target.banned) {
      for (const [t, s] of tokens) if (s.userId === target.id) tokens.delete(t);
    }
    save();
    return sendJson(res, 200, { ok: true, banned: target.banned });
  }

  // 后台: 设为代理 / 取消代理 (只有开通代理的人才能拿分成)
  if (req.method === 'POST' && p === '/api/admin/agent') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const { username, isAgent } = body;
    const target = data.users.find((u) => u.username === username);
    if (!target) return sendJson(res, 404, { ok: false, error: msg(lang, 'userNotFound') });
    target.isAgent = !!isAgent;
    save();
    return sendJson(res, 200, { ok: true, isAgent: target.isAgent });
  }

  // 后台: 确认提现已到账
  if (req.method === 'POST' && p === '/api/admin/withdrawal-complete') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const { id } = body;
    const wd = data.withdrawals.find((w) => w.id === id);
    if (!wd) return sendJson(res, 404, { ok: false, error: msg(lang, 'withdrawalNotFound') });
    wd.status = 'completed';
    wd.completedAt = Date.now();
    save();
    return sendJson(res, 200, { ok: true });
  }

  // 批量生成卡
  if (req.method === 'POST' && p === '/api/admin/generate') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const { amount, count } = body;
    const amt = Number(amount);
    const n = Math.min(Math.max(parseInt(count) || 1, 1), 500);
    if (!AMOUNTS.includes(amt)) return sendJson(res, 400, { ok: false, error: msg(lang, 'amountNotInTiers') });
    const made = [];
    const existing = new Set(data.cards.map((c) => norm(c.no)));
    for (let i = 0; i < n; i++) {
      let no;
      do { no = randomCardNo(); } while (existing.has(norm(no)));
      existing.add(norm(no));
      const card = { id: crypto.randomUUID(), no, code: randomCardCode(), amount: amt, status: 'unused', redeemedCount: 0, creditedTotal: 0, lastRedeemedAt: 0, createdAt: Date.now() };
      data.cards.unshift(card);
      made.push(card);
    }
    save();
    return sendJson(res, 200, { ok: true, cards: made });
  }

  // 批量导入已有的卡 (每行: 卡号,卡密,金额 或 卡号 卡密 金额)
  if (req.method === 'POST' && p === '/api/admin/import') {
    const body = await readBody(req);
    const lang = langOf(req, body);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const { text } = body;
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const existing = new Set(data.cards.map((c) => norm(c.no)));
    const imported = [];
    const errors = [];
    for (const line of lines) {
      const parts = line.split(/[,\t ]+/).filter(Boolean);
      if (parts.length < 3) { errors.push(line); continue; }
      const [no, code, amtRaw] = parts;
      const amt = Number(amtRaw);
      if (!AMOUNTS.includes(amt) || existing.has(norm(no))) { errors.push(line); continue; }
      existing.add(norm(no));
      const card = { id: crypto.randomUUID(), no: no.toUpperCase(), code: code.toUpperCase(), amount: amt, status: 'unused', redeemedCount: 0, creditedTotal: 0, lastRedeemedAt: 0, createdAt: Date.now() };
      data.cards.unshift(card);
      imported.push(card);
    }
    save();
    return sendJson(res, 200, { ok: true, imported: imported.length, failed: errors.length, errors });
  }

  // 卡列表 + 核销记录
  if (req.method === 'GET' && p === '/api/admin/cards') {
    const lang = langOf(req);
    if (!authed()) return sendJson(res, 401, { ok: false, error: msg(lang, 'loginAdminFirst') });
    const q = (url.searchParams.get('q') || '').toLowerCase();
    let list = data.cards;
    if (q) list = list.filter((c) => c.no.toLowerCase().includes(q) || c.code.toLowerCase().includes(q));
    return sendJson(res, 200, {
      ok: true,
      total: data.cards.length,
      unused: data.cards.filter((c) => c.status === 'unused').length,
      partial: data.cards.filter((c) => c.status === 'partial').length,
      used: data.cards.filter((c) => c.status === 'used').length,
      cards: list.slice(0, 300),
      records: data.records.slice(0, 100),
    });
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`卡密核销系统已启动: http://localhost:${PORT}`);
  console.log(`核销页: http://localhost:${PORT}/redeem.html`);
  console.log(`后台: http://localhost:${PORT}/admin.html (默认密码 admin888)`);
});

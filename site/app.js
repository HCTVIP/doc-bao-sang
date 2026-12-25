const Kind = Object.freeze({ News: 'rss', Document: 'documents' });
const Period = Object.freeze({ Latest: 'moi-nhat', Week: '7-ngay', Month: '30-ngay', Year: '12-thang', All: '5-nam', Custom: 'chon-ngay' });
const PERIODS = [
  [Period.Latest, 'Số báo mới nhất'], [Period.Week, '7 ngày qua'], [Period.Month, '30 ngày qua'],
  [Period.Year, '12 tháng qua'], [Period.All, 'Cả 5 năm'], [Period.Custom, 'Chọn ngày'],
];
const PERIOD_DAYS = { [Period.Week]: 7, [Period.Month]: 30, [Period.Year]: 365 };
const DAYS_SHOWN = 7;
const PER_SECTION = 6;
const DOCUMENTS_ON_FRONT = 8;
const RESULTS_STEP = 100;
const PARALLEL_MONTHS = 6;
const READ_KEY = 'read-links';
const READ_LIMIT = 1000;
// Bản chạy trên máy chủ có API; bản tĩnh trên GitHub Pages thì đọc thẳng các file JSON.
const API = document.querySelector('meta[name="api"]')?.content;

const $ = id => document.getElementById(id);
const DEFAULTS = Object.freeze({ period: Period.Latest, from: '', to: '', source: '', topic: '', query: '' });
const state = { ...DEFAULTS };
const index = { dates: [], months: [], sources: [], topics: [] };
let edition = null;

const VN = { timeZone: 'Asia/Ho_Chi_Minh' };
const longDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', ...VN });
const dayMonth = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', ...VN });
const fullDate = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', ...VN });
const clock = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', ...VN });
const isoDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...VN });
const noon = date => new Date(`${date}T12:00:00+07:00`);
const weekday = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', ...VN });
const shiftDay = (day, offset) => isoDay.format(noon(day).getTime() + offset * 86400000);
const daysAgo = days => isoDay.format(Date.now() - days * 86400000);
const number = value => value.toLocaleString('vi-VN');

// So theo từ nguyên vẹn, riêng từ cuối được gõ dở. Gõ không dấu thì bỏ qua dấu, gõ có dấu thì phân biệt dấu.
const words = text => ` ${text.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
function matcher() {
  const query = words(state.query).trim();
  if (state.query && !query) return () => false;
  const ignoreAccents = fold(query) === query;
  const parts = query.split(' ').filter(Boolean).map((word, i, all) => i === all.length - 1 ? ` ${word}` : ` ${word} `);
  return row => {
    if (!parts.length) return true;
    row.exact ??= words(`${row.title} ${row.code ?? ''}`);
    const text = ignoreAccents ? row.folded ??= fold(row.exact) : row.exact;
    return parts.every(part => text.includes(part));
  };
}

async function getJson(path, cache = 'no-cache') {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

// ---- Hiển thị tin ----
function loadRead() {
  try { return new Set(JSON.parse(localStorage.getItem(READ_KEY)) ?? []); } catch { return new Set(); }
}
const read = loadRead();
function markRead(url, element) {
  read.add(url);
  element.classList.add('read');
  try { localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-READ_LIMIT))); } catch { /* bộ nhớ bị chặn thì bỏ qua */ }
}

// Nội dung từ nguồn ngoài luôn đi qua textContent, không dùng innerHTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function externalLink(item, ...children) {
  // Mở ngay trong tab này để nút Quay lại của trình duyệt đưa về đúng chỗ đang đọc.
  const link = el('a', { href: item.url, rel: 'noreferrer' }, ...children);
  if (read.has(item.url)) link.classList.add('read');
  const mark = () => { markRead(item.url, link); rememberPlace(); };
  link.addEventListener('click', mark);
  link.addEventListener('auxclick', event => event.button === 1 && mark());
  return link;
}

function story(item, { lead = false, summary = lead } = {}) {
  const published = new Date(item.published);
  const image = item.image && el('img', { src: item.image, alt: '', loading: lead ? 'eager' : 'lazy' });
  const link = externalLink(item, image, el('div', {},
    el('h3', { textContent: item.title }),
    summary && item.summary && el('p', { className: 'text', textContent: item.summary }),
    el('p', { className: 'meta', textContent: `${item.source}, ${clock.format(published)} ${dayMonth.format(published)}` })));
  link.classList.add('story');
  link.classList.toggle('lead', lead && Boolean(image));
  link.classList.toggle('plain', !image);
  image?.addEventListener('error', () => {
    image.remove();
    link.classList.remove('lead');
    link.classList.add('plain');
  });
  return link;
}

function documentList(items) {
  return el('ul', { className: 'documents' }, ...items.map(item => el('li', {}, externalLink(item,
    el('p', { className: 'code' }, el('b', { textContent: item.code }), el('span', { textContent: dayMonth.format(new Date(item.published)) })),
    el('p', { className: 'title', textContent: item.title })))));
}

function section(topic, total, shown, body) {
  return el('section', {},
    el('div', { className: 'section-head' },
      el('h2', { textContent: topic }),
      total > shown && el('button', { type: 'button', className: 'more', textContent: `Xem cả ${total}`, onclick: () => change({ topic }) })),
    body);
}

function renderFront(items) {
  const lead = items.find(item => item.type === Kind.News && item.image);
  const parts = [lead && story(lead, { lead: true })];
  for (const topic of index.topics) {
    const all = items.filter(item => item.topic === topic);
    const rest = all.filter(item => item !== lead);
    if (!rest.length) continue;
    const documents = rest[0].type === Kind.Document;
    const shown = rest.slice(0, documents ? DOCUMENTS_ON_FRONT : PER_SECTION);
    parts.push(section(topic, all.length, shown.length + all.length - rest.length,
      documents ? documentList(shown) : el('div', { className: 'grid' }, ...shown.map(item => story(item)))));
  }
  return parts.filter(Boolean);
}

function renderCards(items) {
  const news = items.filter(item => item.type === Kind.News);
  const documents = items.filter(item => item.type === Kind.Document);
  return [news.length && el('div', { className: 'grid' }, ...news.map(item => story(item, { summary: true }))),
    documents.length && documentList(documents)].filter(Boolean);
}

function appendRows(container, items) {
  for (const item of items) {
    const day = item.published.slice(0, 10);
    if (container.lastElementChild?.dataset.day !== day) {
      const group = el('section', { className: 'day' }, el('h2', { textContent: longDate.format(noon(day)) }), el('ul'));
      group.dataset.day = day;
      container.append(group);
    }
    container.lastElementChild.lastElementChild.append(el('li', { className: 'row' }, externalLink(item,
      el('p', { className: 'title', textContent: item.title }),
      el('p', { className: 'meta', textContent: [item.code, item.source, item.topic].filter(Boolean).join(', ') }))));
  }
}

// ---- Lấy dữ liệu ----
function range() {
  if (state.period === Period.Custom) return { from: state.from, to: state.to };
  const days = PERIOD_DAYS[state.period];
  return { from: days ? daysAgo(days - 1) : '', to: '' };
}

function countGroups(rows) {
  const groups = new Map();
  for (const { source, topic } of rows) {
    const key = `${source}|${topic}`;
    if (!groups.has(key)) groups.set(key, { source, topic, total: 0 });
    groups.get(key).total++;
  }
  return [...groups.values()];
}
const chosen = row => (!state.source || row.source === state.source) && (!state.topic || row.topic === state.topic);

const monthCache = new Map();
function loadMonth(month) {
  if (!monthCache.has(month)) {
    const request = getJson(`data/archive/${month}.json`, 'default');
    request.catch(() => monthCache.delete(month)); // để lần sau thử tải lại
    monthCache.set(month, request);
  }
  return monthCache.get(month);
}

// Bản tĩnh: mỗi tháng một file, chỉ tải các tháng nằm trong khoảng đã chọn.
async function rowsFromFiles(isCurrent) {
  const { from, to } = range();
  const matches = matcher();
  const months = index.months.filter(month => month >= from.slice(0, 7) && (!to || month <= to.slice(0, 7)));
  const rows = [];
  for (let start = 0; start < months.length && isCurrent(); start += PARALLEL_MONTHS) {
    if (start) $('status').textContent = `Đang tìm ${start}/${months.length} tháng…`;
    for (const month of await Promise.all(months.slice(start, start + PARALLEL_MONTHS).map(loadMonth))) {
      for (const row of month) {
        const day = row.published.slice(0, 10);
        if (day >= from && (!to || day <= to) && matches(row)) rows.push(row);
      }
    }
  }
  return rows;
}

async function openResults(isCurrent) {
  if (API) {
    return offset => {
      const filters = { q: state.query, ...range(), source: state.source, topic: state.topic };
      const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
      return getJson(`${API}/articles?${params}&limit=${RESULTS_STEP}&offset=${offset}`);
    };
  }
  const rows = await rowsFromFiles(isCurrent);
  const found = rows.filter(chosen);
  return async offset => ({ total: found.length, groups: countGroups(rows), items: found.slice(offset, offset + RESULTS_STEP) });
}

async function loadEdition() {
  const date = index.dates[0];
  edition = await getJson(API ? `${API}/editions/${date}` : `data/${date}.json`);
  const failed = edition.sources.filter(source => !source.ok).map(source => `${source.name} (${source.topic})`);
  $('warning').hidden = !failed.length;
  $('warning').textContent = `Lần cập nhật gần nhất không lấy được tin từ: ${failed.join(', ')}.`;
  $('edition').textContent = `${longDate.format(noon(date))}, cập nhật lúc ${clock.format(new Date(edition.updated))}`;
}

// ---- Bộ lọc ----
const sum = groups => groups.reduce((total, group) => total + group.total, 0);

function option(key, label, active, onclick, count) {
  const button = el('button', { type: 'button', ariaPressed: String(active), onclick },
    el('span', { textContent: label }), count !== undefined && el('span', { className: 'count', textContent: number(count) }));
  button.dataset.key = key;
  return button;
}

function fill(id, buttons) {
  const focused = $(id).contains(document.activeElement) && document.activeElement.dataset.key;
  $(id).replaceChildren(...buttons);
  if (focused !== false) buttons.find(button => button.dataset.key === focused)?.focus({ preventScroll: true });
}

function renderPeriods() {
  fill('periods', PERIODS.map(([period, label]) => option(period, label, period === state.period, () => choosePeriod(period))));
  $('range').hidden = state.period !== Period.Custom;
  $('from').value = state.from;
  $('to').value = state.to;
}

const dayName = day => day === daysAgo(0) ? 'Hôm nay' : day === daysAgo(1) ? 'Hôm qua' : weekday.format(noon(day));
const chosenDay = () => state.period === Period.Custom && state.from === state.to ? state.from : '';
const chooseDay = day => change({ period: Period.Custom, from: day, to: day });

// Bảy ngày gần nhất; đang xem ngày cũ hơn thì dời dải ngày để ngày đó nằm giữa.
function renderDays() {
  const today = daysAgo(0);
  const oldest = $('from').min;
  const day = chosenDay();
  const middle = day && shiftDay(day, Math.floor(DAYS_SHOWN / 2));
  const last = middle && middle < today ? middle : today;
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) => shiftDay(last, i - DAYS_SHOWN + 1)).filter(value => value >= oldest);
  const step = (label, text, target, disabled) => {
    const button = el('button', { type: 'button', className: 'step', ariaLabel: label, title: label, textContent: text, disabled, onclick: () => chooseDay(target()) });
    button.dataset.key = label;
    return button;
  };
  fill('days', [
    step('Ngày trước', '‹', () => shiftDay(day || today, -1), day !== '' && day <= oldest),
    ...days.map(value => {
      const button = el('button', { type: 'button', ariaPressed: String(value === day), onclick: () => chooseDay(value) },
        el('b', { textContent: dayName(value) }), el('span', { textContent: dayMonth.format(noon(value)) }));
      button.dataset.key = value;
      return button;
    }),
    step('Ngày sau', '›', () => shiftDay(day, 1), !day || day >= today),
  ]);
  const strip = $('days');
  const target = strip.querySelector('[aria-pressed="true"]') ?? strip.lastElementChild;
  strip.scrollLeft = target.offsetLeft - strip.offsetLeft - (strip.clientWidth - target.offsetWidth) / 2;
}

// Số tin cạnh mỗi mục là số kết quả sẽ thấy khi bấm vào; mục không có tin thì không hiện.
let groups = [];
function renderFacets() {
  const inSource = groups.filter(group => !state.source || group.source === state.source);
  const facet = (names, field, list) => names.map(name => [name, sum(list.filter(group => group[field] === name))])
    .filter(([name, count]) => count || name === state[field]);
  fill('sources', [option('', 'Tất cả nguồn', !state.source, () => chooseSource(''), sum(groups)),
    ...facet(index.sources, 'source', groups).map(([name, count]) => option(name, name, name === state.source, () => chooseSource(name), count))]);
  fill('topics', [option('', 'Tất cả chuyên mục', !state.topic, () => change({ topic: '' }), sum(inSource)),
    ...facet(index.topics, 'topic', inSource).map(([name, count]) => option(name, name, name === state.topic, () => change({ topic: name }), count))]);
}

function periodLabel() {
  if (state.period !== Period.Custom) return PERIODS.find(([period]) => period === state.period)[1];
  const [from, to] = [state.from, state.to].map(day => fullDate.format(noon(day)));
  return from === to ? `${dayName(state.from)}, ${from}` : `${from} đến ${to}`;
}

function renderActive() {
  const chips = [
    state.query && [`“${state.query}”`, { query: '' }],
    state.period !== Period.Latest && [periodLabel(), { period: Period.Latest }],
    state.source && [state.source, { source: '' }],
    state.topic && [state.topic, { topic: '' }],
  ].filter(Boolean);
  $('active').replaceChildren(...chips.map(([label, patch]) => el('button', { type: 'button', className: 'chip', title: 'Bỏ lọc', onclick: () => change(patch) },
    label, el('span', { textContent: '×', ariaLabel: 'Bỏ lọc' }))),
    chips.length > 1 && el('button', { type: 'button', className: 'more', textContent: 'Xoá tất cả', onclick: () => change(DEFAULTS) }) || '');
  $('summary').textContent = [periodLabel(), state.source, state.topic].filter(Boolean).join(', ');
}

function choosePeriod(period) {
  const patch = { period };
  if (period === Period.Custom && !state.from) Object.assign(patch, { from: daysAgo(6), to: daysAgo(0) });
  change(patch);
}

function chooseSource(source) {
  const hasTopic = groups.some(group => (!source || group.source === source) && group.topic === state.topic);
  change({ source, topic: hasTopic ? state.topic : '' });
}

function change(patch, { push = true } = {}) {
  Object.assign(state, patch);
  // Tìm từ khoá là tìm trong toàn bộ dữ liệu, không chỉ trong số báo mới nhất.
  if (patch.query && state.period === Period.Latest) state.period = Period.All;
  if (!('query' in patch) || push) $('search').value = state.query;
  saveToUrl(push);
  render();
  const top = document.querySelector('.layout').offsetTop;
  if (push && window.scrollY > top && (wide.matches || !$('panel').open)) window.scrollTo({ top });
}

// ---- Dựng trang ----
let currentRun = 0;
async function render(shown = 0) {
  const run = ++currentRun;
  const isCurrent = () => run === currentRun;
  renderPeriods();
  renderDays();
  renderActive();
  renderFacets();
  $('content').ariaBusy = 'true';
  try {
    if (state.period === Period.Latest) {
      if (!edition) await loadEdition();
      if (isCurrent()) showEdition();
    } else {
      $('status').textContent = 'Đang tìm…';
      await showResults(isCurrent, shown);
    }
  } catch (error) {
    console.error(error);
    if (!isCurrent()) return;
    $('status').textContent = '';
    $('content').replaceChildren(el('div', { className: 'empty' }, el('p', { textContent: 'Không tải được tin. Hãy kiểm tra mạng rồi thử lại.' }),
      el('button', { type: 'button', className: 'action', textContent: 'Thử lại', onclick: () => render(shown) })));
  }
  if (isCurrent()) $('content').ariaBusy = 'false';
}

function showCount(total) {
  $('status').textContent = `${number(total)} tin`;
  $('done').textContent = `Xem ${number(total)} tin`;
}

function showEdition() {
  const items = edition.items.filter(chosen);
  groups = countGroups(edition.items);
  renderFacets();
  showCount(items.length);
  $('content').replaceChildren(...(!items.length ? [emptyMessage()] : state.source || state.topic ? renderCards(items) : renderFront(items)));
}

function emptyMessage() {
  return el('div', { className: 'empty' }, el('p', { textContent: 'Không có tin nào khớp với bộ lọc.' }),
    state.period !== Period.All && el('button', { type: 'button', className: 'action', textContent: 'Tìm trong cả 5 năm', onclick: () => change({ period: Period.All }) }));
}

async function showResults(isCurrent, shown) {
  const load = await openResults(isCurrent);
  if (!isCurrent()) return;
  const first = await load(0);
  if (!isCurrent()) return;
  groups = first.groups;
  renderFacets();
  showCount(first.total);
  if (!first.total) return $('content').replaceChildren(emptyMessage());

  const list = el('div');
  const more = el('button', { type: 'button', className: 'action', textContent: 'Xem thêm', onclick: async () => {
    more.disabled = true;
    try { await next(); } catch (error) { console.error(error); more.textContent = 'Lỗi mạng, bấm để thử lại'; }
    more.disabled = false;
  } });
  let count = 0;
  const add = items => {
    appendRows(list, items);
    count += items.length;
    more.hidden = count >= first.total || !items.length;
    more.textContent = 'Xem thêm';
  };
  async function next() {
    const { items } = await load(count);
    if (isCurrent()) add(items);
  }
  add(first.items);
  while (isCurrent() && !more.hidden && count < shown) await next();
  if (isCurrent()) $('content').replaceChildren(list, more);
}

// ---- Địa chỉ trang: tải lại, gửi link hay bấm Quay lại đều giữ nguyên bộ lọc ----
const URL_NAMES = { period: 'ky', from: 'from', to: 'to', source: 'source', topic: 'topic', query: 'q' };
function rememberPlace() {
  history.replaceState({ y: window.scrollY, shown: document.querySelectorAll('.row').length }, '');
}
function saveToUrl(push) {
  const params = new URLSearchParams();
  for (const [name, key] of Object.entries(URL_NAMES)) {
    if (['from', 'to'].includes(name) && state.period !== Period.Custom) continue;
    if (state[name] !== DEFAULTS[name]) params.set(key, state[name]);
  }
  const url = params.size ? `?${params}` : location.pathname;
  if (new URL(url, location.href).href === location.href) return;
  if (push) rememberPlace();
  history[push ? 'pushState' : 'replaceState'](null, '', url);
}
function loadFromUrl() {
  const params = new URLSearchParams(location.search);
  Object.assign(state, DEFAULTS);
  for (const [name, key] of Object.entries(URL_NAMES)) state[name] = params.get(key) ?? DEFAULTS[name];
  const isDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(noon(day).getTime());
  if (!PERIODS.some(([period]) => period === state.period)) state.period = state.query ? Period.All : Period.Latest;
  if (!isDay(state.from) || !isDay(state.to)) {
    state.from = state.to = '';
    if (state.period === Period.Custom) state.period = Period.Latest;
  }
  if (!index.sources.includes(state.source)) state.source = '';
  if (!index.topics.includes(state.topic)) state.topic = '';
  $('search').value = state.query;
}
async function restore() {
  const place = history.state;
  loadFromUrl();
  await render(place?.shown ?? 0);
  if (place?.y) {
    // Phông chữ tải xong làm chữ xuống dòng khác đi, nên phải chờ rồi mới cuộn cho đúng chỗ.
    document.body.getBoundingClientRect();
    await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1500))]);
  }
  window.scrollTo({ top: place?.y ?? 0 });
}

let typing;
$('search').oninput = event => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    const query = event.target.value.trim();
    if (query !== state.query) change({ query, ...(!query && state.period === Period.All ? { period: Period.Latest } : {}) }, { push: false });
  }, 300);
};
$('filters').onsubmit = event => event.preventDefault();
for (const name of ['from', 'to']) {
  $(name).onchange = event => {
    const { value } = event.target;
    if (!value || !event.target.checkValidity()) return; // đang gõ dở
    const patch = { [name]: value };
    if (name === 'from' && value > state.to) patch.to = value;
    if (name === 'to' && value < state.from) patch.from = value;
    change(patch);
  };
}
// Máy tính luôn mở sẵn bộ lọc; điện thoại thì gập lại để thấy tin trước.
const wide = matchMedia('(min-width: 900px)');
const fitPanel = () => { $('panel').open = wide.matches; };
wide.addEventListener('change', fitPanel);
fitPanel();
$('done').onclick = () => {
  $('panel').open = false;
  window.scrollTo({ top: document.querySelector('.layout').offsetTop });
};
window.addEventListener('popstate', restore);
window.addEventListener('pagehide', rememberPlace);

try {
  history.scrollRestoration = 'manual';
  Object.assign(index, await getJson(API ? `${API}/index` : 'data/index.json'));
  $('from').min = $('to').min = `${index.months.at(-1)}-01`;
  $('from').max = $('to').max = daysAgo(0);
  loadEdition().catch(console.error); // để có ngày cập nhật ở đầu trang dù đang xem mục nào
  await restore();
} catch (error) {
  console.error(error);
  $('edition').textContent = 'Không tải được dữ liệu. Hãy kiểm tra mạng rồi tải lại trang.';
}
